package library

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
)

type externalAsset struct {
	URL  string `json:"url" minLength:"1" maxLength:"8192"`
	Kind string `json:"kind" enum:"image,audio,video,attachment"`
}

type downloadedAsset struct {
	name, mediaType string
	data            []byte
}

// IsGlobalUnicast 也包含共享、测试和保留网段。IPv6 仅接受公网单播地址空间，排除隧道和文档网段。
var ipv6Unicast = netip.MustParsePrefix("2000::/3")
var specialNetworks = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("168.63.129.16/32"), // Azure 平台服务地址
	netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"), netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"), netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"), netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

func publicAssetIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Zone() != "" || (ip.Is6() && !ipv6Unicast.Contains(ip)) {
		return false
	}
	for _, prefix := range specialNetworks {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}

func validAssetOrigin(u *url.URL) bool {
	port := map[string]string{"http": "80", "https": "443"}[u.Scheme]
	if u.User != nil || port == "" || (u.Port() != "" && u.Port() != port) {
		return false
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if ip, err := netip.ParseAddr(host); err == nil {
		return publicAssetIP(ip)
	}
	return strings.Contains(host, ".") && !strings.ContainsAny(host, ":%") &&
		!strings.HasSuffix(host, ".localhost") && !strings.HasSuffix(host, ".local") && !strings.HasSuffix(host, ".internal")
}

var errAssetOrigin = errors.New("仅支持公开的 HTTP 或 HTTPS 文件地址，请使用默认端口且不要包含用户名或密码")

// 独立客户端不使用代理。在每次解析后、connect 前核验实际目标，避免 DNS 变化绕过检查。
func checkAssetDial(_ string, address string, _ syscall.RawConn) error {
	addr, err := netip.ParseAddrPort(address)
	if err != nil || (addr.Port() != 80 && addr.Port() != 443) || !publicAssetIP(addr.Addr()) {
		return errAssetOrigin
	}
	return nil
}

var externalAssetClient = &http.Client{
	Timeout: 30 * time.Second,
	Transport: &http.Transport{
		DialContext:            (&net.Dialer{Timeout: 5 * time.Second, Control: checkAssetDial}).DialContext,
		DisableKeepAlives:      true,
		TLSHandshakeTimeout:    5 * time.Second,
		MaxResponseHeaderBytes: 64 << 10,
	},
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		req.Header.Del("Referer")
		if len(via) > 3 || !validAssetOrigin(req.URL) {
			return errAssetOrigin
		}
		return nil
	},
}

func (a externalAsset) download(ctx context.Context, client *http.Client) (*downloadedAsset, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.URL, nil)
	if err != nil || strings.Contains(a.URL, "\\") || !validAssetOrigin(req.URL) {
		return nil, huma.Error422UnprocessableEntity(errAssetOrigin.Error())
	}
	res, err := client.Do(req)
	if err != nil {
		if errors.Is(err, errAssetOrigin) {
			return nil, huma.Error422UnprocessableEntity(errAssetOrigin.Error())
		}
		// 底层错误可能带有完整的临时签名地址。
		return nil, huma.Error502BadGateway("无法连接外部资源，请检查地址或稍后重试")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, huma.Error502BadGateway("外部资源下载失败，请确认链接可公开访问")
	}
	if res.ContentLength > dogecloud.MaxSize {
		return nil, huma.Error413RequestEntityTooLarge("外部资源不能超过 10 MB")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, dogecloud.MaxSize+1))
	if err != nil || len(data) == 0 {
		return nil, huma.Error502BadGateway("外部资源为空或下载不完整")
	}
	if len(data) > dogecloud.MaxSize {
		return nil, huma.Error413RequestEntityTooLarge("外部资源不能超过 10 MB")
	}

	_, params, _ := mime.ParseMediaType(res.Header.Get("Content-Disposition"))
	name := params["filename"]
	if name == "" {
		name = req.URL.Path // 使用原链接的文件名，不带查询参数或跳转后的签名。
	}
	name = strings.TrimSpace(path.Base(strings.ReplaceAll(name, "\\", "/")))
	if name == "" || name == "." || name == ".." || name == "/" || !utf8.ValidString(name) ||
		utf8.RuneCountInString(name) > 255 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		name = a.Kind
	}
	mediaType := externalMediaType(a.Kind, name, res.Header.Get("Content-Type"), data)
	if mediaType == "" {
		return nil, huma.Error422UnprocessableEntity("外链返回了网页或文件类型不符，请使用文件直链")
	}
	if path.Ext(name) == "" {
		ext := map[string]string{"image/jpeg": ".jpg", "audio/mpeg": ".mp3", "video/mp4": ".mp4", "text/plain": ".txt"}[mediaType]
		if ext == "" {
			if extensions, _ := mime.ExtensionsByType(mediaType); len(extensions) > 0 {
				ext = extensions[0]
			}
		}
		if utf8.RuneCountInString(name+ext) <= 255 {
			name += ext
		}
	}
	return &downloadedAsset{name, mediaType, data}, nil
}

func externalMediaType(kind, name, header string, data []byte) string {
	declared, _, _ := mime.ParseMediaType(header)
	head := bytes.TrimLeft(bytes.TrimPrefix(data, []byte("\xef\xbb\xbf")), " \t\r\n\f")
	detected, _, _ := mime.ParseMediaType(http.DetectContentType(head))
	// MP4 和 WebM 可以只含音轨。DetectContentType 只能识别容器。
	audioContainer := kind == "audio" && (detected == "video/mp4" || detected == "video/webm")
	if declared == "" || declared == "application/octet-stream" {
		declared = detected
		if detected == "application/octet-stream" || detected == "text/plain" || detected == "text/xml" {
			if hint, _, _ := mime.ParseMediaType(mime.TypeByExtension(path.Ext(name))); hint != "" {
				declared = hint
			}
		}
		if audioContainer {
			declared = "audio/" + strings.TrimPrefix(detected, "video/")
		}
	}
	if declared == "text/html" || declared == "application/xhtml+xml" || detected == "text/html" ||
		bytes.EqualFold(head[:min(len(head), 5)], []byte("<form")) {
		return ""
	}
	if kind == "attachment" {
		return declared
	}
	if declared == "application/ogg" && detected == "application/ogg" && (kind == "audio" || kind == "video") {
		return kind + "/ogg"
	}
	if !strings.HasPrefix(declared, kind+"/") {
		return ""
	}
	if declared == "image/svg+xml" {
		var svg struct {
			XMLName xml.Name `xml:"svg"`
		}
		if xml.Unmarshal(data, &svg) != nil {
			return ""
		}
		return declared
	}
	if strings.HasPrefix(detected, kind+"/") || detected == "application/octet-stream" || audioContainer ||
		(kind == "audio" || kind == "video") && detected == "application/ogg" {
		return declared
	}
	return ""
}
