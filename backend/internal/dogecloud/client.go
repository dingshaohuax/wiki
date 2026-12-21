// Package dogecloud 存储附件，供 Wiki 鉴权后生成临时 CDN 地址。
package dogecloud

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/md5"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/platform/validate"
	"golang.org/x/sync/singleflight"
)

type Client struct {
	accessKey, secretKey string
	bucket, publicURL    string
	authKey              string
	http                 *http.Client
	prefix               string
	uploads              *singleflight.Group
}

// 密钥或存储配置无效时，禁止上传和读取附件。
func FromEnv() *Client {
	c := &Client{
		prefix:    userDirectory(1),
		uploads:   new(singleflight.Group),
		accessKey: strings.TrimSpace(os.Getenv("DOGECLOUD_ACCESS_KEY")),
		secretKey: strings.TrimSpace(os.Getenv("DOGECLOUD_SECRET_KEY")),
		bucket:    strings.TrimSpace(os.Getenv("DOGECLOUD_BUCKET")),
		authKey:   strings.TrimSpace(os.Getenv("DOGECLOUD_CDN_AUTH_KEY")),
		http: &http.Client{
			Timeout:       45 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	u := validate.Origin(strings.TrimSpace(os.Getenv("DOGECLOUD_PUBLIC_URL")))
	if c.accessKey == "" || c.secretKey == "" || c.bucket == "" || c.authKey == "" || u == nil || u.Scheme != "https" {
		return nil
	}
	// 多吉云的存储测试域名不能启用 URL 鉴权。
	host := strings.TrimRight(strings.ToLower(u.Hostname()), ".")
	if host == "oss.dogecdn.com" || strings.HasSuffix(host, ".oss.dogecdn.com") {
		return nil
	}
	c.publicURL = "https://" + u.Host
	return c
}

func (c *Client) Bucket() string { return c.bucket }

func userDirectory(id int64) string {
	return "users/" + strconv.FormatInt(id, 10) + "/assets/"
}

func (c *Client) ForUser(id int64) *Client {
	if c == nil || id <= 0 {
		return nil
	}
	scoped := *c
	scoped.prefix = userDirectory(id)
	return &scoped
}

var beijing = time.FixedZone("UTC+8", 8*60*60)

const (
	MaxSize            = 10_000_000
	MaxCoverSize       = 5 << 20
	timeFormat         = "20060102-150405"
	hashLength         = 22
	filenameOffset     = hashLength + 1 + len(timeFormat) + 1
	MaxObjectNameBytes = filenameOffset + 255*utf8.UTFMax
)

type Asset struct {
	Name        string    `json:"-"`
	Size        int64     `json:"size,omitempty"`
	ContentType string    `json:"contentType,omitempty"`
	Reused      bool      `json:"-"`
	ModifiedAt  time.Time `json:"-"` // 仅在清理时列举对象使用。
}

func (c *Client) objectKey(hash string, now time.Time, filename string) string {
	return c.prefix + hash + "_" + now.In(beijing).Format(timeFormat) + "_" + filename
}

// 保留云端的完整文件名，站内链接和 CDN 链接使用同一个名字。
func asset(key string, size int64, contentType string) Asset {
	return Asset{Name: path.Base(key), Size: size, ContentType: contentType}
}

func validHash(hash string) bool {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(hash)
	return err == nil && len(hash) == hashLength && len(raw) == 16
}

func validFilename(name string) bool {
	return strings.TrimSpace(name) != "" && name != "." && name != ".." &&
		utf8.ValidString(name) && utf8.RuneCountInString(name) <= 255 &&
		!strings.ContainsAny(name, "/\\") && strings.IndexFunc(name, unicode.IsControl) < 0
}

func ValidObjectName(name string) bool {
	_, valid := ObjectTime(name)
	return valid
}

// ObjectTime 校验存储对象名，并取出 Wiki 首次上传时写入的北京时间。
func ObjectTime(name string) (time.Time, bool) {
	// 指纹本身可能包含下划线，只在固定位置分隔。
	if len(name) <= filenameOffset || len(name) > MaxObjectNameBytes ||
		name[hashLength] != '_' || name[filenameOffset-1] != '_' ||
		!validHash(name[:hashLength]) || !validFilename(name[filenameOffset:]) {
		return time.Time{}, false
	}
	uploaded, err := time.ParseInLocation(timeFormat, name[hashLength+1:filenameOffset-1], beijing)
	return uploaded, err == nil
}

// EscapeName 将文件名放入单个 URL 路径段，避免空格、括号等破坏 Markdown 链接。
func EscapeName(name string) string {
	return strings.ReplaceAll(url.QueryEscape(name), "+", "%20")
}

type response struct {
	Code int
	Data struct {
		Bucket, Key string
		Files       []fileInfo
		Continue    string
	}
}

type fileInfo struct {
	Key, MimeType, Type string
	Fsize               int64
	Status              int
	PutTime             int64
}

func (f fileInfo) check() error {
	if f.Fsize <= 0 || f.Fsize > MaxSize {
		return huma.Error502BadGateway("多吉云返回的文件信息无效")
	}
	if f.Status != 0 {
		return huma.Error409Conflict("此附件已被禁用")
	}
	return nil
}

func (c *Client) do(req *http.Request, signedBody []byte) (*response, error) {
	// 删除请求签名包含原始 JSON。GET 和简单上传 PUT 的签名不含请求体。
	mac := hmac.New(sha1.New, []byte(c.secretKey))
	io.WriteString(mac, req.URL.RequestURI()+"\n")
	mac.Write(signedBody)
	req.Header.Set("Authorization", "TOKEN "+c.accessKey+":"+hex.EncodeToString(mac.Sum(nil)))
	res, err := c.http.Do(req)
	if err != nil {
		return nil, huma.Error502BadGateway("无法连接多吉云，请稍后重试")
	}
	defer res.Body.Close()
	var result response
	// 列表每页可包含 1000 个文件名，JSON 可能对非 ASCII 字符逐个转义。
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(&result) != nil || result.Code != 200 {
		return nil, huma.Error502BadGateway("多吉云请求失败，请检查存储配置或稍后重试")
	}
	return &result, nil
}

func (c *Client) list(ctx context.Context, prefix, after string, limit int) (*response, error) {
	query := url.Values{"bucket": {c.bucket}, "prefix": {prefix}, "limit": {strconv.Itoa(limit)}}
	if after != "" {
		query.Set("continue", after)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.dogecloud.com/oss/file/list.json?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	result, err := c.do(req, nil)
	if err != nil {
		return nil, err
	}
	if result.Data.Files == nil {
		return nil, huma.Error502BadGateway("多吉云未返回文件列表")
	}
	if next := result.Data.Continue; next != "" && (next <= after || !strings.HasPrefix(next, prefix)) {
		return nil, huma.Error502BadGateway("多吉云返回的分页信息无效")
	}
	return result, nil
}

// Exists 只核对原对象，不能用同指纹的另一个文件或同名前缀的备份代替。
func (c *Client) Exists(ctx context.Context, name string) (bool, error) {
	if !ValidObjectName(name) {
		return false, huma.Error422UnprocessableEntity("文件名无效")
	}
	key := c.prefix + name
	after := ""
	for {
		result, err := c.list(ctx, key, after, 1)
		if err != nil {
			return false, err
		}
		for _, file := range result.Data.Files {
			if file.Key == key {
				if err := file.check(); err != nil {
					return false, err
				}
				return true, nil
			}
		}
		next := result.Data.Continue
		if next == "" {
			return false, nil
		}
		after = next
	}
}

// Find 只查单个完整指纹的前缀。空结果允许上传，查询失败则不能当作未命中。
func (c *Client) Find(ctx context.Context, hash string) (Asset, error) {
	if !validHash(hash) {
		return Asset{}, huma.Error422UnprocessableEntity("文件指纹无效")
	}
	prefix := c.prefix + hash + "_"
	result, err := c.list(ctx, prefix, "", 1)
	if err != nil {
		return Asset{}, err
	}
	if len(result.Data.Files) == 0 {
		return Asset{}, nil
	}
	file := result.Data.Files[0]
	if !strings.HasPrefix(file.Key, prefix) || !ValidObjectName(strings.TrimPrefix(file.Key, c.prefix)) {
		return Asset{}, huma.Error502BadGateway("多吉云返回的文件信息无效")
	}
	if err := file.check(); err != nil {
		return Asset{}, err
	}
	// 多吉云列表有时只返回 type: "file"，按已存文件的扩展名识别转码后的格式。
	mediaType, _, _ := mime.ParseMediaType(file.MimeType)
	if mediaType == "" || mediaType == "application/octet-stream" {
		mediaType, _, _ = mime.ParseMediaType(mime.TypeByExtension(path.Ext(file.Key)))
	}
	if mediaType == "" {
		mediaType = "application/octet-stream"
	}
	found := asset(file.Key, file.Fsize, mediaType)
	found.Reused = true
	return found, nil
}

func fingerprint(data []byte) string {
	sum := sha256.Sum256(data)
	return base64.RawURLEncoding.EncodeToString(sum[:16])
}

// FindExported 核对转码前后两个指纹。ZIP 中的原图指纹只能用于定位候选对象。
func (c *Client) FindExported(ctx context.Context, hash, originalHash string) (Asset, error) {
	found, err := c.Find(ctx, hash)
	if err != nil || found.Name != "" || originalHash == hash || !validHash(originalHash) {
		return found, err
	}
	candidate, err := c.Find(ctx, originalHash)
	if err != nil || candidate.Name == "" || candidate.ContentType != "image/webp" {
		return Asset{}, err
	}
	data, err := c.ReadAsset(ctx, candidate.Name)
	if err != nil || fingerprint(data) != hash {
		return Asset{}, err
	}
	return candidate, nil
}

func (c *Client) Upload(ctx context.Context, filename, contentType, sourceHash string, data []byte, limitBytes int64) (Asset, error) {
	if !validFilename(filename) || len(data) == 0 {
		return Asset{}, huma.Error422UnprocessableEntity("文件名或内容无效")
	}
	if len(data) > MaxSize {
		return Asset{}, huma.Error413RequestEntityTooLarge("上传文件不能超过 10 MB")
	}
	mediaType, _, _ := mime.ParseMediaType(contentType)
	if mediaType == "" || mediaType == "application/octet-stream" {
		mediaType = http.DetectContentType(data)
	}
	// 仅浏览器转码的 WebP 需要客户端提供原图指纹，其余文件按实际上传内容计算。
	if sourceHash == "" {
		sourceHash = fingerprint(data)
	} else if mediaType != "image/webp" || http.DetectContentType(data) != "image/webp" {
		return Asset{}, huma.Error422UnprocessableEntity("只有转码后的 WebP 图片可以指定原图指纹")
	}

	// 预查与提交之间可能已有其他文档完成上传。合并同一指纹的并发提交，再查一次。
	for {
		result, err, shared := c.uploads.Do(c.prefix+sourceHash, func() (any, error) {
			asset, err := c.Find(ctx, sourceHash)
			if err == nil && asset.Name == "" {
				asset, err = c.uploadNew(ctx, sourceHash, filename, mediaType, data, limitBytes)
			}
			if err != nil && ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return asset, err
		})
		// 发起请求的标签页关闭时，仍在等待的其他标签页重新查重。
		if (err == context.Canceled || err == context.DeadlineExceeded) && ctx.Err() == nil {
			continue
		}
		if err != nil {
			return Asset{}, err
		}
		stored := result.(Asset)
		// 并发请求可能复用了另一份转码结果，封面需要校验实际存储的内容。
		stored.Reused = stored.Reused || shared
		return stored, nil
	}
}

type quotaExceededError struct {
	huma.ErrorModel
	Code           string `json:"code"`
	RemainingBytes int64  `json:"remainingBytes"`
	RequiredBytes  int64  `json:"requiredBytes"`
}

// 仅新文件占用额度，超额用户也可以继续复用已有文件。
func (c *Client) uploadNew(ctx context.Context, hash, filename, mediaType string, data []byte, limitBytes int64) (Asset, error) {
	if limitBytes > 0 {
		files, err := c.ListAssets(ctx)
		if err != nil {
			return Asset{}, err
		}
		remaining := max(limitBytes-TotalBytes(files), 0)
		if required := int64(len(data)); required > remaining {
			return Asset{}, &quotaExceededError{
				ErrorModel: huma.ErrorModel{
					Status: http.StatusConflict,
					Title:  http.StatusText(http.StatusConflict),
					Detail: "个人存储空间不足，请在「个人设置 → 存储空间」清理文件或联系站长扩容",
				},
				Code:           "storage_quota_exceeded",
				RemainingBytes: remaining,
				RequiredBytes:  required,
			}
		}
		if err := ctx.Err(); err != nil {
			return Asset{}, err
		}
		// 一旦开始写入，等待存储服务响应或 HTTP 客户端超时，再让下一个上传检查额度。
		ctx = context.WithoutCancel(ctx)
	}
	return c.put(ctx, c.objectKey(hash, time.Now(), filename), filename, mediaType, data)
}

func (c *Client) put(ctx context.Context, key, filename, mediaType string, data []byte) (Asset, error) {
	query := url.Values{"bucket": {c.bucket}, "key": {key}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut,
		"https://api.dogecloud.com/oss/upload/put.json?"+query.Encode(), bytes.NewReader(data))
	if err != nil {
		return Asset{}, err
	}
	disposition := "attachment"
	if strings.HasPrefix(mediaType, "image/") || strings.HasPrefix(mediaType, "audio/") || strings.HasPrefix(mediaType, "video/") {
		disposition = "inline"
	}
	req.Header.Set("Content-Type", mediaType)
	req.Header.Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": filename}))

	result, err := c.do(req, nil)
	if err != nil {
		return Asset{}, err
	}
	if result.Data.Bucket != c.bucket || result.Data.Key != key {
		return Asset{}, huma.Error502BadGateway("多吉云上传失败，请检查存储配置或稍后重试")
	}
	return asset(key, int64(len(data)), mediaType), nil
}

// 多吉云 URL 鉴权方式 A。签名包含编码后的请求路径，不含域名和查询参数。
func cdnSignature(escapedPath string, expires int64, nonce, key string) string {
	fields := strconv.FormatInt(expires, 10) + "-" + nonce + "-0"
	sum := md5.Sum([]byte(escapedPath + "-" + fields + "-" + key))
	return fields + "-" + hex.EncodeToString(sum[:])
}

// SignedURL 在 Wiki 完成权限检查后调用，临时地址 60 秒后失效。
func (c *Client) SignedURL(name string) (string, error) {
	if !ValidObjectName(name) {
		return "", huma.Error404NotFound("附件不存在")
	}
	u, err := url.Parse(c.publicURL + "/" + c.prefix + EscapeName(name))
	if err != nil || c.authKey == "" {
		return "", huma.Error503ServiceUnavailable("附件服务配置无效")
	}
	u.RawQuery = "auth_key=" + cdnSignature(u.EscapedPath(), time.Now().Add(time.Minute).Unix(), rand.Text(), c.authKey)
	return u.String(), nil
}

// ReadCover 用于校验复用的封面。
func (c *Client) ReadCover(ctx context.Context, name string) ([]byte, error) {
	return c.read(ctx, name, MaxCoverSize, "封面图片不能超过 5 MiB")
}

// ReadAsset 仅在 Wiki 已核对阅读权限后用于导出附件。
func (c *Client) ReadAsset(ctx context.Context, name string) ([]byte, error) {
	return c.read(ctx, name, MaxSize, "附件不能超过 10 MB")
}

// 只从已签名的 CDN 地址读取，不转发浏览器 Cookie。无 Content-Length 时同样限制读取量。
func (c *Client) read(ctx context.Context, name string, limit int64, sizeError string) ([]byte, error) {
	link, err := c.SignedURL(name)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, huma.Error502BadGateway("附件地址无效")
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, huma.Error502BadGateway("无法连接附件服务")
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return nil, huma.Error404NotFound("附件不存在")
	}
	if res.StatusCode != http.StatusOK {
		return nil, huma.Error502BadGateway("附件读取失败")
	}
	if res.ContentLength > limit {
		return nil, huma.Error413RequestEntityTooLarge(sizeError)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(data) == 0 {
		return nil, huma.Error502BadGateway("附件数据无效")
	}
	if int64(len(data)) > limit {
		return nil, huma.Error413RequestEntityTooLarge(sizeError)
	}
	return data, nil
}
