package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"gorm.io/gorm"
)

func checkPermissions(t *testing.T, tx *gorm.DB, handler http.Handler, admin *http.Cookie,
	request func(string, string, string, *http.Cookie, int) *httptest.ResponseRecorder,
	checkChapters func(string, *http.Cookie, ...int64) string) {
	t.Helper()
	if err := tx.SavePoint("permissions").Error; err != nil {
		t.Fatal(err)
	}
	const asset = "/api/assets/doc-4/" + assetHash + "_20261215-173025_test.png"
	request("PUT", "documents/4", `{"title":"孙文档","content":"私密正文 ![](`+asset+`)","version":1}`, admin, 200)

	const parent = "documents/2/permission"
	const book = "books/1/permission"
	const protect = `{"permission":"password","password":"chapter-secret"}`
	const keep = `{"permission":"password"}`
	const public = `{"permission":"public"}`
	checkArticle := func(public bool, locked *library.ReadLock, cookies ...*http.Cookie) {
		t.Helper()
		req := httptest.NewRequest("GET", "/api/articles/4", nil)
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		var view library.ArticleView
		if res.Code != 200 || res.Header().Get("Cache-Control") != "no-store" ||
			json.Unmarshal(res.Body.Bytes(), &view) != nil || view.Public != public || !reflect.DeepEqual(view.Locked, locked) {
			t.Fatalf("独立阅读权限有误：%d %s", res.Code, res.Body)
		}
		body := res.Body.String()
		if strings.Contains(body, `"documents"`) || strings.Contains(body, "父文档") || strings.Contains(body, "子文档") ||
			strings.Contains(body, "chapter-secret") || strings.Contains(body, "$2") {
			t.Fatalf("独立阅读不应泄露目录或密码：%s", body)
		}
		if locked != nil {
			if view.Article != nil || strings.Contains(body, "私密正文") || strings.Contains(body, "孙文档") {
				t.Fatalf("未解锁时独立阅读返回了文档内容：%s", body)
			}
		} else if view.Article == nil || view.Article.ID != 4 || !strings.Contains(view.Article.Content, "私密正文") {
			t.Fatalf("独立阅读未返回目标正文：%s", body)
		}
	}
	checkArticle(true, nil)
	unlock := func(target, password string) *http.Cookie {
		t.Helper()
		res := request("POST", target+"/unlock", `{"password":"`+password+`"}`, nil, 204)
		cookies := res.Result().Cookies()
		if len(cookies) != 1 || !cookies[0].HttpOnly || strings.Contains(cookies[0].Value, password) {
			t.Fatalf("%s 未返回安全的解锁凭据", target)
		}
		return cookies[0]
	}
	for _, path := range []string{book, parent} {
		request("PUT", path, protect, nil, 401)
		request("PUT", path, keep, admin, 422)
		request("PUT", path, `{"permission":"password","password":"   "}`, admin, 422)
		request("PUT", path, `{"permission":"password","password":"`+strings.Repeat("字", 25)+`"}`, admin, 422)
	}

	// 上级密码保护所有下级正文和附件，公开目录仍保留标题。
	for _, response := range []*httptest.ResponseRecorder{
		request("PUT", parent, protect, admin, 200),
		request("GET", "books/public", "", nil, 200),
		request("GET", "documents/2", "", admin, 200),
	} {
		body := response.Body.String()
		if strings.Contains(body, "chapter-secret") || strings.Contains(body, "$2") {
			t.Fatal("响应中泄露了密码或哈希")
		}
		if !strings.Contains(body, `"passwordProtected":true`) {
			t.Fatalf("设置后未返回密码访问状态：%s", body)
		}
	}
	checkChapters("books/public", nil, 1, 2, 3, 4)
	checkChapters("documents/recent", nil, 1)
	for _, path := range []string{"documents/2", "documents/4?readonly=false"} {
		if strings.Contains(request("GET", path, "", nil, 403).Body.String(), "私密正文") {
			t.Fatalf("%s 未解锁时返回了正文", path)
		}
	}
	request("GET", "documents/4", "", admin, 200)
	checkArticle(false, &library.ReadLock{Scope: "document", ID: 2})
	checkArticle(false, nil, admin)
	request("GET", asset, "", nil, 404)
	request("POST", "documents/2/unlock", `{"password":"wrong"}`, nil, 403)
	chapter := unlock("documents/2", "chapter-secret")
	// 升级前已经设置的口令继续有效，只检查 visible 的旧服务不再收录这些文档。
	if err := tx.Exec("UPDATE wiki_documents SET visible = true WHERE id = 2").Error; err != nil {
		t.Fatal(err)
	}
	if err := library.Init(tx); err != nil {
		t.Fatal(err)
	}
	var visible bool
	if err := tx.Raw("SELECT visible FROM wiki_documents WHERE id = 2").Scan(&visible).Error; err != nil || visible {
		t.Fatalf("旧服务仍能公开密码文档：%v", err)
	}
	request("PUT", parent, keep, admin, 200)
	request("GET", "documents/4", "", chapter, 200)
	checkArticle(false, nil, chapter)
	request("GET", asset, "", chapter, 503) // 已通过权限检查，测试环境未配置文件服务。
	checkChapters("documents/recent", chapter, 1)
	req := httptest.NewRequest("GET", "/book/public/4", nil)
	req.SetPathValue("path", "public")
	req.SetPathValue("id", "4")
	req.AddCookie(chapter)
	html := httptest.NewRecorder()
	documentHandler(tx, []byte("<html><head><title>Wiki</title></head><body></body></html>"))(html, req)
	if strings.Contains(html.Body.String(), "私密正文") || strings.Contains(html.Body.String(), "initial-document") {
		t.Fatal("密码访问的文档不应输出 HTML 快照或首屏 JSON")
	}

	// 编辑手册基本信息不能清除密码。手册与章节的凭据不能互相替代。
	request("PUT", book, `{"permission":"password","password":"book-secret"}`, admin, 200)
	request("PUT", "books/1", `{"categoryId":1,"path":"public","title":"手册","cover":"","description":"","position":0}`, admin, 200)
	request("PUT", "books/1", `{"categoryId":1,"path":"public","title":"手册","cover":"","description":"","position":0,"visible":true}`, admin, 200)
	if err := tx.Raw("SELECT visible FROM wiki_books WHERE id = 1").Scan(&visible).Error; err != nil || visible {
		t.Fatalf("编辑手册不应让旧服务公开密码手册：%v", err)
	}
	res := request("GET", "books/public", "", chapter, 200)
	var manual struct {
		Book      struct{ PasswordProtected bool }
		Locked    bool
		Documents []json.RawMessage
	}
	if json.Unmarshal(res.Body.Bytes(), &manual) != nil || !manual.Book.PasswordProtected || !manual.Locked || len(manual.Documents) != 0 {
		t.Fatalf("手册未解锁时应只返回手册信息和锁定标记：%s", res.Body)
	}
	checkChapters("documents/recent", nil)
	request("GET", "documents/4", "", chapter, 403)
	handbook := unlock("books/1", "book-secret")
	request("GET", "documents/1", "", chapter, 403)
	forged := *chapter
	forged.Name = handbook.Name
	request("GET", "documents/1", "", &forged, 403)
	checkChapters("books/public", handbook, 1, 2, 3, 4)
	request("GET", "documents/1", "", handbook, 200)
	request("GET", "documents/4", "", handbook, 403)
	req = httptest.NewRequest("GET", "/api/documents/4", nil)
	req.AddCookie(chapter)
	req.AddCookie(handbook)
	res = httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if res.Code != 200 || !strings.Contains(res.Body.String(), "私密正文") {
		t.Fatalf("两级解锁后未获取正文：%d %s", res.Code, res.Body)
	}
	// 独立阅读无需手册目录，按手册、上级、本文逐级提示，跳过未设密码的中间章节。
	const self = "documents/4/permission"
	request("PUT", self, protect, admin, 200)
	checkArticle(false, &library.ReadLock{Scope: "book", ID: 1})
	checkArticle(false, &library.ReadLock{Scope: "document", ID: 2}, handbook)
	checkArticle(false, &library.ReadLock{Scope: "document", ID: 4}, handbook, chapter)
	req = httptest.NewRequest("POST", "/api/documents/4/unlock", strings.NewReader(`{"password":"chapter-secret"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(handbook)
	req.AddCookie(chapter)
	res = httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if res.Code != 204 || len(res.Result().Cookies()) != 1 {
		t.Fatalf("多级密码下本文解锁失败：%d %s", res.Code, res.Body)
	}
	checkArticle(false, nil, handbook, chapter, res.Result().Cookies()[0])
	request("PUT", self, public, admin, 200)
	checkArticle(false, nil, handbook, chapter)
	request("PUT", book, `{"permission":"hidden"}`, admin, 200)
	request("GET", "articles/4", "", admin, 404)
	request("GET", "articles/4", "", handbook, 404)
	request("GET", "books/public", "", handbook, 404)
	request("GET", "documents/1", "", handbook, 404)
	request("PUT", book, public, admin, 200)
	request("GET", "documents/4", "", nil, 403)
	request("PUT", parent, `{"permission":"password","password":"changed"}`, admin, 200)
	request("GET", "documents/4", "", chapter, 403)
	checkArticle(false, &library.ReadLock{Scope: "document", ID: 2}, chapter)
	request("GET", asset, "", chapter, 404)
	request("PUT", parent, public, admin, 200)
	request("GET", "documents/4", "", nil, 200)
	for _, target := range []string{parent, self} {
		request("PUT", target, `{"permission":"hidden"}`, admin, 200)
		request("GET", "articles/4", "", admin, 404)
		request("GET", "articles/4", "", nil, 404)
		request("PUT", target, public, admin, 200)
	}
	if err := tx.RollbackTo("permissions").Error; err != nil {
		t.Fatal(err)
	}
}
