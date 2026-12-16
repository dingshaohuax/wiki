//go:build production

package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWebRoutes(t *testing.T) {
	mux := http.NewServeMux()
	registerWeb(mux, nil)
	index, err := assets.ReadFile("dist/index.html")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/", "/recent?q=go", "/books", "/category/1", "/book/vue", "/guestbook", "/admin/cleanup"} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		if response.Code != http.StatusOK || !bytes.Equal(response.Body.Bytes(), index) {
			t.Errorf("GET %s 未返回前端首页，状态码 %d", path, response.Code)
		}
	}
	for _, path := range []string{"/assets/missing.js", "/api/missing", "/book/vue/1/extra"} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		if response.Code != http.StatusNotFound {
			t.Errorf("GET %s 返回 %d，预期 404", path, response.Code)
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
