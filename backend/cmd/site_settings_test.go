package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"gorm.io/gorm"
)

func checkSiteSettings(t *testing.T, db *gorm.DB, cookie *http.Cookie,
	request func(string, string, string, *http.Cookie, int) *httptest.ResponseRecorder) {
	t.Helper()
	check := func(res *httptest.ResponseRecorder, want library.SiteSettings) {
		t.Helper()
		var got library.SiteSettings
		if json.Unmarshal(res.Body.Bytes(), &got) != nil || got != want || res.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("站点设置应为 %+v，得到 %s，缓存设置 %q", want, res.Body, res.Header().Get("Cache-Control"))
		}
	}
	check(request("GET", "site-settings", "", nil, 200), library.SiteSettings{
		Name: "丁的知识库", Brand: "Wiki", Title: "丁的知识库", Subtitle: "记录技术与生活，整理一路上的思考。",
	})
	const draft = `{"name":" 站点 ","brand":"导航","title":"开卷","subtitle":" ","icon":"https://example.com/i.png","banner":"https://example.com/b.png"}`
	request("PUT", "site-settings", draft, nil, 401)
	saved := library.SiteSettings{Name: "站点", Brand: "导航", Title: "开卷", Icon: "https://example.com/i.png", Banner: "https://example.com/b.png"}
	check(request("PUT", "site-settings", draft, cookie, 200), saved)
	for from, to := range map[string]string{
		"站点": " ", "导航": strings.Repeat("长", 25), "开卷": "",
		saved.Icon: "javascript:alert(1)", saved.Banner: "/api/assets/site-banner/invalid",
	} {
		request("PUT", "site-settings", strings.Replace(draft, from, to, 1), cookie, 422)
	}
	// 再次启动和被拒绝的写入都不能覆盖已保存的设置。
	if err := library.Init(db); err != nil {
		t.Fatal(err)
	}
	check(request("GET", "site-settings", "", nil, 200), saved)
}
