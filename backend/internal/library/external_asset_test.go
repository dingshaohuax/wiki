package library

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
)

type externalRoundTrip func(*http.Request) (*http.Response, error)

func (f externalRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func checkExternalError(t *testing.T, err error, status int) {
	t.Helper()
	var e huma.StatusError
	if !errors.As(err, &e) || e.GetStatus() != status || strings.Contains(err.Error(), "secret") {
		t.Fatalf("外部资源应返回 %d 且不泄露签名，得到 %v", status, err)
	}
}

func TestExternalAssetDial(t *testing.T) {
	for _, address := range []string{
		"0.0.0.0:80", "0.1.2.3:443", "127.0.0.1:80", "10.1.2.3:443", "172.16.0.1:80",
		"192.168.0.1:80", "100.100.100.200:80", "169.254.169.254:80", "168.63.129.16:80",
		"192.0.2.1:443", "198.18.0.1:443", "203.0.113.1:443", "224.0.0.1:80", "240.0.0.1:80",
		"[::1]:80", "[::ffff:127.0.0.1]:443", "[::ffff:169.254.169.254]:80",
		"[fd00:ec2::254]:443", "[fe80::1%en0]:80", "[64:ff9b::a00:1]:80", "[2002:a00:1::]:80",
		"[2001:db8::1]:80", "[3fff::1]:443", "unresolved.example:443", "1.1.1.1:8080",
	} {
		if checkAssetDial("tcp", address, nil) == nil {
			t.Errorf("不应连接 %s", address)
		}
	}
	for _, address := range []string{"1.1.1.1:80", "[2606:4700:4700::1111]:443"} {
		if err := checkAssetDial("tcp", address, nil); err != nil {
			t.Errorf("应接受公网地址 %s: %v", address, err)
		}
	}
}

func TestExternalAssetOrigin(t *testing.T) {
	const source = "https://cdn.example/title.pdf?token=secret"
	for _, bad := range []string{
		"file:///tmp/a", "ftp://cdn.example/a", "https://user:secret@cdn.example/a",
		"https://localhost/a", "http://127.0.0.1/a", "http://169.254.169.254",
		"http://[::ffff:10.0.0.1]/a", "http://metadata.google.internal/a", "http://cdn.example:443/a",
		"https://cdn.example:8080/a", "https://cdn.example:80/a",
	} {
		client := *externalAssetClient
		var calls int
		client.Transport = externalRoundTrip(func(req *http.Request) (*http.Response, error) {
			calls++
			return &http.Response{StatusCode: 302, Header: http.Header{"Location": {bad}}, Body: http.NoBody}, nil
		})
		_, err := (externalAsset{bad, "attachment"}).download(t.Context(), &client)
		checkExternalError(t, err, 422)
		_, err = (externalAsset{source, "attachment"}).download(t.Context(), &client)
		checkExternalError(t, err, 422)
		if calls != 1 {
			t.Fatalf("直连或跳转到 %s 未拦截，发出了 %d 次请求", bad, calls)
		}
	}
}

func TestExternalAssetRedirect(t *testing.T) {
	client := *externalAssetClient
	input := externalAsset{"https://cdn.example:443/%E8%AF%B4%E6%98%8E%20v1.pdf?token=secret", "attachment"}
	const pdf = "%PDF-1.7"
	calls := 0
	client.Transport = externalRoundTrip(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.Method != http.MethodGet || req.Referer() != "" || req.Header.Get("Cookie") != "" || req.Header.Get("Authorization") != "" {
			t.Fatalf("外部请求不应携带凭证或来源：%v", req.Header)
		}
		if calls == 1 {
			if req.URL.Query().Get("token") != "secret" {
				t.Fatal("下载请求应保留原签名")
			}
			return &http.Response{StatusCode: 302, Header: http.Header{
				"Location": {"https://cdn.example/r/file?id=2"}, "Set-Cookie": {"session=secret"},
			}, Body: http.NoBody}, nil
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(pdf))}, nil
	})
	file, err := input.download(t.Context(), &client)
	if err != nil || calls != 2 || file.name != "说明 v1.pdf" || file.mediaType != "application/pdf" || string(file.data) != pdf {
		t.Fatalf("下载结果有误：%+v %v", file, err)
	}

	calls = 0
	client.Transport = externalRoundTrip(func(req *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 301, Header: http.Header{"Location": {"/next"}}, Body: http.NoBody}, nil
	})
	_, err = input.download(t.Context(), &client)
	checkExternalError(t, err, 422)
	if calls != 4 {
		t.Fatalf("最多允许三次重定向，发出了 %d 次请求", calls)
	}
}

func TestExternalAssetMediaType(t *testing.T) {
	const png = "\x89PNG\r\n\x1a\ncontent"
	for _, tt := range []struct {
		kind, header, data, want string
	}{
		{"image", "application/octet-stream", png, "image/png"},
		{"image", "image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg"/>`, "image/svg+xml"},
		{"image", "image/svg+xml", "\xef\xbb\xbf<?xml version=\"1.0\"?><svg/><!-- end -->", "image/svg+xml"},
		{"image", "image/svg+xml", "<svg/><svg/>", ""},
		{"image", "image/svg+xml", "<svg/>text", ""},
		{"audio", "audio/mpeg", "ID3audio", "audio/mpeg"},
		{"audio", "application/ogg", "OggS\x00audio", "audio/ogg"},
		{"audio", "application/octet-stream", "\x1a\x45\xdf\xa3audio", "audio/webm"},
		{"video", "", "\x1a\x45\xdf\xa3video", "video/webm"},
		{"attachment", "application/pdf", "%PDF-1.7", "application/pdf"},
		{"attachment", "text/plain; charset=UTF-8", "notes", "text/plain"},
		{"attachment", "text/html; charset=UTF-8", "login", ""},
		{"attachment", "application/pdf", "\xef\xbb\xbf   <!DOCTYPE html><title>登录</title>", ""},
		{"attachment", "application/octet-stream", "<form>登录</form>", ""},
		{"image", "image/png", "<html>登录</html>", ""},
		{"image", "image/svg+xml", "<xml/>", ""},
		{"image", "image/jpeg", "%PDF-1.7", ""},
		{"audio", "audio/mpeg", png, ""},
		{"video", "audio/mpeg", "ID3audio", ""},
	} {
		if got := externalMediaType(tt.kind, "download", tt.header, []byte(tt.data)); got != tt.want {
			t.Errorf("%s %s %q 类型 = %q，应为 %q", tt.kind, tt.header, tt.data, got, tt.want)
		}
	}
}

func TestExternalAssetResponses(t *testing.T) {
	client := *externalAssetClient
	input := externalAsset{"http://cdn.example:80/download?token=secret", "attachment"}
	data := strings.Repeat("x", dogecloud.MaxSize+1)
	for _, tt := range []struct {
		status int
		length int64
		body   string
		want   int
	}{
		{403, -1, "secret", 502},
		{200, -1, "", 502},
		{200, dogecloud.MaxSize + 1, "", 413},
		{200, -1, data, 413},
		{200, -1, data[1:], 200},
	} {
		client.Transport = externalRoundTrip(func(*http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: tt.status, ContentLength: tt.length, Body: io.NopCloser(strings.NewReader(tt.body)),
				Header: http.Header{"Content-Disposition": {"attachment; filename*=UTF-8''..%2F%E6%89%8B%E5%86%8C.txt"}},
			}, nil
		})
		got, err := input.download(t.Context(), &client)
		if tt.want != 200 {
			checkExternalError(t, err, tt.want)
		} else if err != nil || got.name != "手册.txt" || len(got.data) != dogecloud.MaxSize {
			t.Fatalf("边界大小或下载文件名处理错误：%v", err)
		}
	}
}
