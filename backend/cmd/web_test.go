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
	registerWeb(mux)
	index, err := assets.ReadFile("dist/index.html")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/", "/recent?q=go", "/books", "/category/1", "/book/vue", "/book/vue/入门", "/guestbook"} {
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
