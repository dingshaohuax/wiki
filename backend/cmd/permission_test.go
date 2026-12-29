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
		if strings.Contains(body, `"documents"`) || strings.Contains(body, `"menu"`) ||
			strings.Contains(body, "父文档") || strings.Contains(body, "子文档") ||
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
		request("GET", "books/public?username=owner", "", nil, 200),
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
	checkChapters("books/public?username=owner", nil, 1, 2, 3, 4)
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
	// 重启后保留访问口令，密码文档仍禁止匿名阅读。
	if err := library.Init(tx, testSchema); err != nil {
		t.Fatal(err)
	}
	var visible bool
	if err := tx.Raw("SELECT visible FROM documents WHERE id = 2").Scan(&visible).Error; err != nil || visible {
		t.Fatalf("密码文档不应允许匿名阅读：%v", err)
	}
	request("PUT", parent, keep, admin, 200)
	request("GET", "documents/4", "", chapter, 200)
	checkArticle(false, nil, chapter)
	request("GET", asset, "", chapter, 503) // 已通过权限检查，测试环境未配置文件服务。
	checkChapters("documents/recent", chapter, 1)
	req := httptest.NewRequest("GET", "/owner/public/4", nil)
	req.SetPathValue("username", "owner")
	req.SetPathValue("path", "public")
	req.SetPathValue("id", "4")
	req.AddCookie(chapter)
	html := httptest.NewRecorder()
	parsePage([]byte("<html><head><title>Wiki</title></head><body></body></html>")).documentHandler(tx, false)(html, req)
	if strings.Contains(html.Body.String(), "私密正文") || strings.Contains(html.Body.String(), "initial-document") {
		t.Fatal("密码访问的文档不应输出 HTML 快照或首屏 JSON")
	}

	// 编辑手册基本信息不能清除密码。手册与章节的凭据不能互相替代。
	request("PUT", book, `{"permission":"password","password":"book-secret"}`, admin, 200)
	request("PUT", "books/1", `{"categoryId":1,"path":"public","title":"手册","cover":"","description":"","position":0}`, admin, 200)
	request("PUT", "books/1", `{"categoryId":1,"path":"public","title":"手册","cover":"","description":"","position":0,"visible":true}`, admin, 422)
	if err := tx.Raw("SELECT visible FROM books WHERE id = 1").Scan(&visible).Error; err != nil || visible {
		t.Fatalf("编辑手册不应公开密码手册：%v", err)
	}
	res := request("GET", "books/public?username=owner", "", chapter, 200)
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
	checkChapters("books/public?username=owner", handbook, 1, 2, 3, 4)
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
	request("GET", "books/public?username=owner", "", handbook, 404)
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
	checkArticleMenu(t, tx, admin, request)
	if err := tx.RollbackTo("permissions").Error; err != nil {
		t.Fatal(err)
	}
}

func checkArticleMenu(t *testing.T, tx *gorm.DB, admin *http.Cookie, request wikiRequest) {
	t.Helper()
	// 从非顶层的 3 分享。同级按位置排序，隐藏和另设密码的分支下各有公开文档。
	if err := tx.Exec(`INSERT INTO documents(id, user_id, book_id, parent_id, position, title, content, visible) VALUES
		(5, 1, 1, 4, 1, '加密分支下级', '', true),
		(6, 1, 1, 3, 3, '修改方案', '其他正文', true),
		(7, 1, 1, 3, 2, '问题确定', '', true),
		(8, 1, 1, 6, 1, '方案详情', '详情正文', true),
		(9, 1, 1, 3, 4, '隐藏分支', '', false),
		(10, 1, 1, 9, 1, '隐藏分支下级', '', true)`).Error; err != nil {
		t.Fatal(err)
	}
	const protect = `{"permission":"password","password":"secret"}`
	request("PUT", "documents/8/slug", `{"slug":"详情","expectedBookId":1}`, admin, 200)
	request("PUT", "documents/4/permission", protect, admin, 200)
	unlocked := sessionCookie(t, request("POST", "documents/4/unlock", `{"password":"secret"}`, nil, 204))
	want := []map[string]any{
		{"id": 3.0, "parentId": nil, "title": "子文档"},
		{"id": 7.0, "parentId": 3.0, "title": "问题确定"},
		{"id": 6.0, "parentId": 3.0, "title": "修改方案"},
		{"id": 8.0, "parentId": 6.0, "title": "方案详情"},
	}
	check := func(path string, cookie *http.Cookie, id int64, content string, public bool) {
		t.Helper()
		res := request("GET", path, "", cookie, 200)
		var view struct {
			Article library.Document
			Book    *library.ArticleBook
			Public  bool
			Menu    []map[string]any
		}
		if json.Unmarshal(res.Body.Bytes(), &view) != nil || view.Article.ID != id || view.Article.Content != content ||
			view.Public != public || !reflect.DeepEqual(view.Menu, want) {
			t.Fatalf("%s 分享菜单或正文错误：%s", path, res.Body)
		}
		if id == 8 {
			if view.Article.Slug == nil || *view.Article.Slug != "详情" || view.Book == nil ||
				view.Book.Username != "owner" || view.Book.Path != "public" {
				t.Fatalf("独立阅读页缺少当前子文档的分享路径：%s", res.Body)
			}
		} else if view.Book != nil {
			t.Fatalf("无 Slug 的章节不应返回手册路径：%s", res.Body)
		}
		for _, hidden := range []string{"手册", "父文档", "私密正文", "其他正文", "隐藏分支", "加密分支", "$2"} {
			if strings.Contains(res.Body.String(), hidden) {
				t.Fatalf("%s 返回分享范围外的信息：%s", path, res.Body)
			}
		}
	}
	for _, cookie := range []*http.Cookie{nil, unlocked, admin} {
		check("articles/3", cookie, 3, "", true)
		check("articles/8?root=3", cookie, 8, "详情正文", true)
		for _, path := range []string{"articles/1?root=3", "articles/4?root=3", "articles/5?root=3", "articles/10?root=3"} {
			request("GET", path, "", cookie, 404)
		}
	}
	// 分享根本身可解锁。切换到下级仍要先通过根的权限检查。
	request("PUT", "documents/3/permission", protect, admin, 200)
	locked := request("GET", "articles/8?root=3", "", nil, 200).Body.String()
	if !strings.Contains(locked, `"locked"`) || strings.Contains(locked, `"menu"`) ||
		strings.Contains(locked, `"article"`) || strings.Contains(locked, `"book":`) {
		t.Fatalf("分享根解锁前不应返回菜单、正文或手册路径：%s", locked)
	}
	root := sessionCookie(t, request("POST", "documents/3/unlock", `{"password":"secret"}`, nil, 204))
	check("articles/8?root=3", root, 8, "详情正文", false)
	for _, path := range []string{"documents/6/permission", "documents/7/permission"} {
		request("PUT", path, `{"permission":"hidden"}`, admin, 200)
	}
	request("GET", "articles/8?root=3", "", root, 404)
	if body := request("GET", "articles/3", "", root, 200).Body.String(); strings.Contains(body, `"menu"`) {
		t.Fatalf("无可读下级时不应返回菜单：%s", body)
	}
}
