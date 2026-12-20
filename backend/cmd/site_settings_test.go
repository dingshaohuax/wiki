package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/auth"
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
		RegistrationSettings: auth.RegistrationSettings{RequireApproval: true}, Name: "Wiki", Brand: "Wiki",
	})
	const documents = "admin/document-settings"
	const reference = `{"referenceAssets":true}`
	checkDocuments := func(res *httptest.ResponseRecorder, want bool) {
		t.Helper()
		var got struct {
			ReferenceAssets *bool `json:"referenceAssets"`
		}
		if json.Unmarshal(res.Body.Bytes(), &got) != nil || got.ReferenceAssets == nil || *got.ReferenceAssets != want || res.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("跨文档粘贴引用原资源应为 %t，得到 %s，缓存设置 %q", want, res.Body, res.Header().Get("Cache-Control"))
		}
	}
	request("GET", documents, "", nil, 401)
	request("PUT", documents, reference, nil, 401)
	checkDocuments(request("GET", documents, "", cookie, 200), false)
	checkDocuments(request("PUT", documents, reference, cookie, 200), true)
	for _, invalid := range []string{`{}`, `{"referenceAssets":null}`, `{"referenceAssets":"false"}`} {
		request("PUT", documents, invalid, cookie, 422)
	}
	const draft = `{"name":" 站点 ","brand":"导航","icon":"https://example.com/i.png","allowRegistration":false,"requireApproval":true}`
	request("PUT", "site-settings", draft, nil, 401)
	request("PUT", "site-settings", strings.Replace(draft, "{", `{"banner":"https://example.com/b.png",`, 1), cookie, 422)
	saved := library.SiteSettings{RegistrationSettings: auth.RegistrationSettings{RequireApproval: true}, Name: "站点", Brand: "导航", Icon: "https://example.com/i.png"}
	check(request("PUT", "site-settings", draft, cookie, 200), saved)
	for from, to := range map[string]string{
		"站点": " ", "导航": strings.Repeat("长", 25),
		`"brand":"导航"`: `"brand":"导航\u0000"`,
		saved.Icon:     "javascript:alert(1)",
	} {
		request("PUT", "site-settings", strings.Replace(draft, from, to, 1), cookie, 422)
	}
	enabled := strings.Replace(draft, `"allowRegistration":false`, `"allowRegistration":true`, 1)
	request("PUT", "site-settings", enabled, cookie, 422)
	auto := strings.Replace(enabled, `"requireApproval":true`, `"requireApproval":false`, 1)
	request("PUT", "site-settings", auto, cookie, 200)
	if raw := request("GET", "session", "", nil, 200).Body.String(); !strings.Contains(raw, `"allowRegistration":true`) || !strings.Contains(raw, `"requireApproval":false`) {
		t.Fatalf("开放注册开关未实时生效 %s", raw)
	}
	check(request("PUT", "site-settings", draft, cookie, 200), saved)
	// 从可配置首页文案的版本升级，保留其余设置。
	if err := db.Exec("ALTER TABLE site_settings ADD COLUMN title text, ADD COLUMN subtitle text").Error; err != nil {
		t.Fatal(err)
	}
	if err := library.Init(db, testSchema); err != nil {
		t.Fatal(err)
	}
	checkDocuments(request("GET", documents, "", cookie, 200), true)
	var obsolete int
	if err := db.Raw("SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'site_settings' AND column_name IN ('title', 'subtitle')").Scan(&obsolete).Error; err != nil || obsolete != 0 {
		t.Fatalf("旧首页字段未移除: %d %v", obsolete, err)
	}
	public := request("GET", "site-settings", "", nil, 200)
	check(public, saved)
	if strings.Contains(public.Body.String(), "banner") || strings.Contains(public.Body.String(), "referenceAssets") {
		t.Fatalf("公开站点设置不应包含横幅或文档设置：%s", public.Body)
	}
	checkDocuments(request("PUT", documents, `{"referenceAssets":false}`, cookie, 200), false)
	// 再次启动时保留切换后的复制模式。
	if err := library.Init(db, testSchema); err != nil {
		t.Fatal(err)
	}
	checkDocuments(request("GET", documents, "", cookie, 200), false)
	check(request("GET", "site-settings", "", nil, 200), saved)
}
