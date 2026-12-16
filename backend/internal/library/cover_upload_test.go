package library

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2/humatest"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
)

func TestSVGCoverUploadAndReuse(t *testing.T) {
	t.Setenv("DOGECLOUD_ACCESS_KEY", "test")
	t.Setenv("DOGECLOUD_SECRET_KEY", "test")
	t.Setenv("DOGECLOUD_BUCKET", "wiki")
	t.Setenv("DOGECLOUD_PUBLIC_URL", "https://cdn.example.com")
	t.Setenv("DOGECLOUD_CDN_AUTH_KEY", "test")
	const svg = `<?xml version="1.0" standalone="no"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10Z"/></svg>`
	sum := sha256.Sum256([]byte(svg))
	hash := base64.RawURLEncoding.EncodeToString(sum[:16])
	var key, stored string
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()
	http.DefaultTransport = externalRoundTrip(func(req *http.Request) (*http.Response, error) {
		var body string
		switch req.URL.Path {
		case "/oss/file/list.json":
			body = `{"code":200,"data":{"files":[]}}`
			if key != "" && strings.HasPrefix(key, req.URL.Query().Get("prefix")) {
				body = fmt.Sprintf(`{"code":200,"data":{"files":[{"key":%q,"fsize":%d,"mimeType":"image/svg+xml"}]}}`, key, len(stored))
			}
		case "/oss/upload/put.json":
			data, err := io.ReadAll(req.Body)
			if err != nil || key != "" || req.Header.Get("Content-Type") != "image/svg+xml" || string(data) != svg {
				t.Fatalf("应以 image/svg+xml 原样上传一次，收到 %v %q %v", req.Header, data, err)
			}
			key, stored = req.URL.Query().Get("key"), string(data)
			body = fmt.Sprintf(`{"code":200,"data":{"bucket":"wiki","key":%q}}`, key)
		case "/" + key:
			body = stored
		default:
			t.Fatalf("意外的存储请求 %s", req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})

	_, api := humatest.New(t)
	registerAssets(api, api, nil, dogecloud.FromEnv())
	check := func(res *httptest.ResponseRecorder, status int, scope string) {
		t.Helper()
		var got struct{ ContentType, URL string }
		if res.Code != status || json.Unmarshal(res.Body.Bytes(), &got) != nil || got.ContentType != "image/svg+xml" ||
			!strings.HasPrefix(got.URL, "/api/assets/"+scope+"/") || !strings.HasSuffix(got.URL, "_cover.svg") {
			t.Fatalf("SVG 封面响应有误：%d %s", res.Code, res.Body)
		}
	}
	check(api.Post("/api/assets/book-cover?filename=cover.svg", "Content-Type: image/svg+xml", strings.NewReader(svg)), 201, "book-cover")
	check(api.Get("/api/assets/site-banner?hash="+hash), 200, "site-banner")

	// 云端对象的文件名和 MIME 没变，复用时仍须检查实际内容。
	stored = `<html/>`
	if res := api.Get("/api/assets/category-cover?hash=" + hash); res.Code != 422 {
		t.Fatalf("应拒绝复用伪装成 SVG 的网页，得到 %d %s", res.Code, res.Body)
	}
}
