//go:build production

package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
)

func TestWebRoutes(t *testing.T) {
	mux := http.NewServeMux()
	index, err := assets.ReadFile("dist/index.html")
	if err != nil {
		t.Fatal(err)
	}
	settings := &library.SiteSettings{Name: "读书 & 旅行", Icon: "https://example.org/icon.png"}
	parsePage(index).registerIndex(mux, func(*http.Request) *library.SiteSettings { return settings })
	for path, label := range map[string]string{
		"/": "首页", "/recent?q=go": "最近", "/books": "知识库", "/category/1": "知识库",
		"/review": "注册审核", "/admin/setup": "初始化站长", "/admin/users": "用户管理", "/admin/documents": "文档设置",
		"/account/profile": "基本资料", "/account/security": "账户安全", "/account/storage": "存储空间",
		"/guestbook": "留言板", "/admin/cleanup": "资源清理", "/admin/settings": "站点设置",
	} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		html := response.Body.String()
		if strings.Contains(html, `class="landing-story"`) != (path == "/") {
			t.Errorf("GET %s 静态首页内容错误", path)
		}
		if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" ||
			!strings.Contains(html, "<title>"+label+" · 读书 &amp; 旅行</title>") ||
			!strings.Contains(html, `<link rel="icon" href="https://example.org/icon.png">`) ||
			strings.Count(html, `rel="icon"`) != 1 || strings.Count(html, `id="site-settings"`) != 1 ||
			!strings.Contains(html, `id="root"`) || !strings.Contains(html, `type="module"`) ||
			strings.Contains(html, "<html data-initial-article") {
			t.Errorf("GET %s 未返回带站点配置的页面，状态码 %d，内容 %s", path, response.Code, html)
		}
	}
	mux = http.NewServeMux()
	registerWeb(mux, nil, false)
	for _, path := range []string{"/assets/missing.js", "/api/missing", "/book/vue/1", "/mine", "/admin/missing", "/covers/missing", "/src/app.tsx", "/person/a/b/c"} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		if response.Code != http.StatusNotFound {
			t.Errorf("GET %s 返回 %d，预期 404", path, response.Code)
		}
	}
	for _, name := range []string{"book", "study", "teach", "write", "together"} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/covers/landing/"+name+".avif", nil))
		if response.Code != http.StatusOK || response.Body.Len() == 0 {
			t.Errorf("首页插画 %s 未加载", name)
		}
	}
	for _, path := range []string{"/logo.svg", "/covers/sea.svg"} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		if response.Code != http.StatusOK || !strings.Contains(response.Header().Get("Content-Type"), "image/svg+xml") {
			t.Errorf("GET %s 未返回静态资源", path)
		}
	}
}

func TestReaderBootstrap(t *testing.T) {
	index, err := assets.ReadFile("dist/index.html")
	if err != nil {
		t.Fatal(err)
	}
	head, body, ok := bytes.Cut(index, []byte("</head>"))
	if !ok || !bytes.Contains(head, []byte("[data-reader-booting] #initial-article")) ||
		!bytes.Contains(head, []byte("setAttribute('data-reader-booting'")) ||
		!bytes.Contains(head, []byte("removeAttribute('data-reader-booting'")) {
		t.Fatal("静态正文的隐藏规则和超时恢复脚本必须内联在 head 中")
	}
	if !bytes.Contains(body, []byte(`id="initial-reader" hidden`)) ||
		!bytes.Contains(body, []byte(`class="reader-document-skeleton"`)) {
		t.Fatal("入口模块加载前需要有默认隐藏的阅读器骨架")
	}
}
