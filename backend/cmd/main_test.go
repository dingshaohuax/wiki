package main

import (
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/artalk"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"github.com/dingshaohuax/wiki/backend/internal/library"
	"github.com/dingshaohuax/wiki/backend/internal/platform/database"
	"gorm.io/gorm"
)

type loginCodes chan string

func (codes loginCodes) Write(p []byte) (int, error) {
	if m := regexp.MustCompile(`本地(?:登录|设置密码|修改密码)验证码 ([0-9]{6})`).FindSubmatch(p); m != nil {
		codes <- string(m[1])
	}
	return len(p), nil
}

var testSchema = "wiki_test_" + rand.Text()

func testAuth(t *testing.T, db *gorm.DB) *auth.Auth {
	t.Helper()
	admin, err := auth.New(db)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close() })
	return admin
}

func testComments(t *testing.T) *artalk.Client {
	t.Helper()
	comments, err := artalk.FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	return comments
}

func testRequests(t *testing.T, handler *http.Handler) wikiRequest {
	return func(method, path, body string, cookie *http.Cookie, status int) *httptest.ResponseRecorder {
		t.Helper()
		if !strings.HasPrefix(path, "/") {
			path = "/api/" + path
		}
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if method == "POST" && strings.Contains(path, "?filename=") && strings.HasSuffix(path, ".png") {
			req.Header.Set("Content-Type", "image/png")
		} else if method == "POST" && strings.HasSuffix(path, ".svg") {
			req.Header.Set("Content-Type", "image/svg+xml")
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		res := httptest.NewRecorder()
		(*handler).ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, res.Code, status, res.Body)
		}
		return res
	}
}

func testSite(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("TEST_PGSQL_PARAMS")
	if dsn == "" {
		t.Skip("未配置 TEST_PGSQL_PARAMS")
	}
	t.Setenv("PGSQL_PARAMS", dsn)
	db, closeDB, err := database.OpenPostgres()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { closeDB() })
	tx := db.Begin()
	t.Cleanup(func() { tx.Rollback() })
	// 生产关闭自动建表时，连接本身就应只查找 wiki 下的业务表。
	var path string
	if err := tx.Raw("SHOW search_path").Row().Scan(&path); err != nil || path != database.Schema {
		t.Fatalf("初始 search_path = %q，期望 %q，错误 %v", path, database.Schema, err)
	}
	if err := library.Init(tx, testSchema); err != nil {
		t.Fatal(err)
	}
	if err := tx.Raw("SELECT current_schema()").Row().Scan(&path); err != nil || path != testSchema {
		t.Fatalf("当前 schema = %q，期望临时 schema %q，错误 %v", path, testSchema, err)
	}

	if err := tx.Exec("INSERT INTO users (id, is_admin, email, username, session_version) VALUES (1, true, 'admin@example.com', 'owner', ?)", rand.Text()).Error; err != nil {
		t.Fatal(err)
	}
	t.Setenv("AUTH_LOG_CODE", "true")
	t.Setenv("REDIS_ADDR", "")
	return tx
}

func TestWiki(t *testing.T) {
	tx := testSite(t)
	t.Setenv("WIKI_PUBLIC_URL", "")
	t.Setenv("DOGECLOUD_ACCESS_KEY", "")
	comments := rankingServer(t)
	t.Setenv("ARTALK_SERVER", comments.URL+"/")
	t.Setenv("ARTALK_SITE", "Team Notes")
	for _, key := range []string{"ARTALK_ADMIN_NAME", "ARTALK_ADMIN_EMAIL", "ARTALK_ADMIN_PASSWORD"} {
		t.Setenv(key, "")
	}
	t.Setenv("EMAIL_SMTP_HOST", "")
	for _, key := range []string{"REDIS_ADDR", "REDIS_PASSWORD", "REDIS_DB"} {
		t.Setenv(key, os.Getenv("TEST_"+key))
	}
	admin := testAuth(t, tx)
	client := testComments(t)
	first, _ := newHandler(tx, admin, client)
	handler := first
	request := testRequests(t, &handler)
	checkChapters := func(path string, session *http.Cookie, want ...int64) string {
		t.Helper()
		var list struct {
			library.DocumentList
			NextCursor string `json:"nextCursor"`
		}
		if err := json.Unmarshal(request("GET", path, "", session, 200).Body.Bytes(), &list); err != nil {
			t.Fatal(err)
		}
		var ids []int64
		for _, doc := range list.Documents {
			ids = append(ids, doc.ID)
		}
		if !slices.Equal(ids, want) {
			t.Fatalf("%s 文档 ID = %v，期望 %v", path, ids, want)
		}
		return list.NextCursor
	}
	config := request("GET", "session", "", nil, 200)
	if !strings.Contains(config.Body.String(), `"artalkServer":"`+comments.URL+`"`) {
		t.Fatalf("缺少公开评论地址: %s", config.Body)
	}
	const category = `{"name":"知识库","description":"","cover":""}`
	request("POST", "categories", category, nil, 401)
	for _, op := range []struct{ method, path string }{
		{"GET", "admin/cleanup"}, {"PUT", "admin/cleanup"},
		{"POST", "admin/cleanup/scan"}, {"POST", "admin/cleanup/run"},
	} {
		request(op.method, op.path, "", nil, 401)
	}
	const upload = "documents/1/assets?filename=demo.json"
	const lookup = "documents/1/assets?hash=" + assetHash
	request("POST", upload, "{}", nil, 401)
	request("GET", lookup, "", nil, 401)
	for _, route := range []string{"assets/book-cover", "assets/category-cover", "assets/site-icon", "assets/site-banner"} {
		request("GET", route+"?hash="+assetHash, "", nil, 401)
		request("POST", route+"?filename=image.png", "x", nil, 401)
	}
	cookie := loginWithCode(t, request)
	if strings.Contains(request("GET", "session", "", cookie, 200).Body.String(), `"commentAdmin":true`) {
		t.Fatal("只配置公开统计时不应开放评论管理")
	}

	if os.Getenv("REDIS_ADDR") != "" {
		handler, _ = newHandler(tx, testAuth(t, tx), client)
	}
	checkSiteSettings(t, tx, cookie, request)
	checkUnconfiguredCleanup(t, cookie, request)
	request("POST", "categories", `{"name":"分类\u0000","description":"","cover":""}`, cookie, 422)
	request("POST", "categories", category, cookie, 201)
	request("PUT", "categories/1", `{"name":"知识库","description":"","cover":"/covers/vue.svg"}`, cookie, 422)
	const cover = "https://example.com/vue.svg"
	request("POST", "books", `{"categoryId":1,"path":"book","title":"手册","description":"简介\u0000","cover":"","position":0}`, cookie, 422)
	request("POST", "books", `{"categoryId":1,"path":"private","title":"手册","cover":"`+cover+`","description":"","position":0,"visible":false}`, cookie, 201)
	for _, route := range []string{"assets/book-cover", "assets/category-cover"} {
		request("GET", route+"?hash="+assetHash, "", cookie, 503)
		request("POST", route+"?filename=image.png", "x", cookie, 503)
	}
	checkHTML := func(id int64, want string) {
		t.Helper()
		var html string
		if err := tx.Raw("SELECT html FROM documents WHERE id = ?", id).Scan(&html).Error; err != nil || !strings.Contains(html, want) {
			t.Fatalf("文档 %d 未保存对应的 HTML，得到 %q，错误 %v", id, html, err)
		}
	}
	request("POST", "documents", `{"bookId":1,"title":"文档","content":"初稿"}`, cookie, 201)
	request("POST", upload, "", cookie, 400)
	request("POST", upload, strings.Repeat("x", 10_000_001), cookie, 413)
	request("POST", upload, "{}", cookie, 503)
	request("POST", "documents/1/assets/external", `{"url":"https://example.invalid/a.png","kind":"image"}`, cookie, 503)
	request("GET", lookup, "", cookie, 503)
	checkHTML(1, "<p>初稿</p>")
	// 手动保存未修改的文档，保留首屏 HTML、版本和更新时间。
	if err := tx.Exec(`UPDATE documents SET html = '<p id="snapshot">初稿</p>', updated_at = '2000-01-01' WHERE id = 1`).Error; err != nil {
		t.Fatal(err)
	}
	request("PUT", "documents/1", `{"title":"文档","content":"初稿","version":1}`, cookie, 200)
	checkHTML(1, `<p id="snapshot">初稿</p>`)
	var unchanged bool
	if err := tx.Raw("SELECT version = 1 AND updated_at = '2000-01-01' FROM documents WHERE id = 1").Scan(&unchanged).Error; err != nil || !unchanged {
		t.Fatalf("标题和正文未修改时不应产生新修订：%v", err)
	}
	request("GET", "books/private?username=owner", "", nil, 404)
	request("PUT", "books/1", `{"categoryId":1,"path":"private","title":"手册","cover":"`+cover+`","description":"新简介","position":0}`, cookie, 200)
	request("GET", "books/private?username=owner", "", nil, 404)
	request("GET", "documents/1", "", nil, 404)
	request("GET", "/doc/1", "", cookie, 404)
	checkChapters("documents/recent", nil)
	checkChapters("documents/recent", cookie)
	const edited = "documents/recent?username=owner&edited=true"
	request("GET", edited, "", nil, 403)
	request("GET", "documents/recent?edited=true", "", cookie, 403)
	checkChapters(edited, cookie, 1)
	checkRecentCover := func(path string, user *http.Cookie) {
		t.Helper()
		var recent library.RecentDocuments
		res := request("GET", path, "", user, 200)
		if json.Unmarshal(res.Body.Bytes(), &recent) != nil || len(recent.Documents) != 1 ||
			recent.Documents[0].BookCover != cover || recent.Documents[0].CategoryName != "知识库" {
			t.Fatalf("最近文档缺少所属手册封面或分类：%s", res.Body)
		}
	}
	checkRecentCover(edited, cookie)
	edit := `{"title":"文档","content":"**修订**\n\n` + strings.Repeat("文", 600) + `\n![](https://example.org/first.png)","version":1}`
	request("PUT", "documents/1", edit, cookie, 200)
	request("PUT", "documents/1", edit, cookie, 409)
	request("PUT", "documents/1", strings.Replace(edit, "修订", "过期版本", 1), cookie, 409)
	checkHTML(1, "<strong>修订</strong>")

	saveCover := func(cover string) {
		res := request("PUT", "books/1", `{"categoryId":1,"path":"public","title":"手册","cover":"`+cover+`","description":"","position":0}`, cookie, 200)
		var book library.Book
		if json.Unmarshal(res.Body.Bytes(), &book) != nil || book.Cover != cover {
			t.Fatalf("手册封面未保存：%s", res.Body)
		}
	}
	saveCover(cover)
	request("PUT", "books/1/permission", `{"permission":"public"}`, cookie, 200)
	checkRecentCover("documents/recent", nil)
	saveCover("")
	checkLink := func(path, want string) {
		t.Helper()
		headers := request("GET", path, "", nil, 302).Header()
		if headers.Get("Location") != want || headers.Get("Cache-Control") != "no-store" {
			t.Fatalf("文档永久链接应临时跳转至 %s，实际响应头 %v", want, headers)
		}
	}
	checkLink("/doc/1", "/owner/public/1")
	request("PUT", "documents/1/slug", `{"slug":"概览","expectedBookId":1}`, cookie, 200)
	checkLink("/doc/1?atk_comment=23&atk_notify_key=demo&other=ignored",
		"/owner/public/"+url.PathEscape("概览")+"?atk_comment=23&atk_notify_key=demo")
	request("PUT", "categories/1", `{"name":"开发笔记","description":"","cover":"`+cover+`"}`, cookie, 200)
	var handbook library.Handbook
	if err := json.Unmarshal(request("GET", "books/public?username=owner", "", nil, 200).Body.Bytes(), &handbook); err != nil {
		t.Fatal(err)
	}
	if handbook.Book.CategoryID != 1 || handbook.CategoryName != "开发笔记" {
		t.Fatalf("阅读页应返回所属分类编号和最新名称，得到 %d %q", handbook.Book.CategoryID, handbook.CategoryName)
	}
	request("POST", "documents/import", `{"bookId":1,"documents":[
		{"parentIndex":null,"title":"父文档","content":""},
		{"parentIndex":0,"title":"子文档","content":""},
		{"parentIndex":1,"title":"孙文档","content":"私密正文"}
	]}`, cookie, 201)
	checkHTML(4, "<p>私密正文</p>")
	checkChapters("documents/recent", nil, 4, 3, 2, 1)
	if err := tx.Exec("UPDATE documents SET created_at = now() - interval '1 day' WHERE id > 1").Error; err != nil {
		t.Fatal(err)
	}
	checkChapters("documents/recent", nil, 1, 4, 3, 2)
	checkChapters("documents/recent?q=@owner", nil, 1, 4, 3, 2)
	checkChapters("documents/recent?q="+url.QueryEscape("手册"), nil, 1, 4, 3, 2)
	checkRankings(t, tx, cookie, request)
	checkPermissions(t, tx, handler, cookie, request, checkChapters)
	const hide, show = `{"permission":"hidden"}`, `{"permission":"public"}`
	checkChapters("books/public?username=owner", nil, 1, 2, 3, 4)
	request("PUT", "documents/2/permission", hide, nil, 401)
	request("PUT", "documents/2/permission", `{}`, cookie, 422)
	request("PUT", "documents/99/permission", hide, cookie, 404)
	request("PUT", "documents/2/permission", hide, cookie, 200)
	request("PUT", "documents/2/slug", `{"slug":"hidden","expectedBookId":1}`, cookie, 200)
	request("PUT", "documents/2", `{"title":"父文档","content":"新稿","version":1}`, cookie, 200)
	checkChapters("books/public?username=owner", nil, 1)
	checkChapters("books/public?username=owner&readonly=true", cookie, 1)
	checkChapters("books/public?username=owner", cookie, 1, 2, 3, 4)
	checkChapters("documents/recent", nil, 1)
	checkChapters("documents/recent", cookie, 1)
	var recent library.RecentDocuments
	if err := json.Unmarshal(request("GET", "documents/recent", "", nil, 200).Body.Bytes(), &recent); err != nil {
		t.Fatal(err)
	}
	if len(recent.Documents) != 1 || recent.Documents[0].Excerpt != "修订" || recent.Documents[0].CreatedAt.IsZero() ||
		recent.Documents[0].Image != "https://example.org/first.png" {
		t.Fatalf("「最近」列表中的文档摘要、配图或时间有误：%+v", recent.Documents)
	}
	var catalog library.Catalog
	if err := json.Unmarshal(request("GET", "library", "", nil, 200).Body.Bytes(), &catalog); err != nil {
		t.Fatal(err)
	}
	if len(catalog.Categories) != 1 || catalog.Categories[0].Cover != cover {
		t.Fatal("分类列表未返回保存的封面地址")
	}
	if len(catalog.Books) != 1 || catalog.Books[0].DocumentCount != 1 {
		t.Fatalf("访客手册文档计数有误：%+v", catalog.Books)
	}
	summary := request("GET", "library?view=summary", "", nil, 200)
	if !strings.Contains(summary.Body.String(), `"stats":{"categories":1,"books":1,"documents":1}`) {
		t.Fatalf("首页统计不应包含隐藏章节及其后代：%s", summary.Body)
	}
	for _, path := range []string{"documents/2", "documents/3", "documents/4?readonly=false"} {
		body := request("GET", path, "", nil, 404).Body.String()
		if !strings.Contains(body, "暂不可见") || strings.Contains(body, "私密正文") {
			t.Fatalf("%s 隐藏文档响应有误：%s", path, body)
		}
	}
	request("GET", "documents/4?readonly=true", "", cookie, 404)
	request("GET", "documents/4", "", cookie, 200)
	request("GET", "/doc/2", "", nil, 404)
	private := request("GET", "/doc/4", "", cookie, 404).Header()
	if private.Get("Location") != "" || private.Get("Cache-Control") != "no-store" {
		t.Fatalf("隐藏目录的文档应禁止跳转和缓存：%v", private)
	}

	request("PUT", "documents/3/move", `{"targetId":1,"placement":"inside"}`, cookie, 200)
	checkChapters("books/public?username=owner", nil, 1, 3, 4)
	request("PUT", "documents/3/move", `{"targetId":2,"placement":"inside"}`, cookie, 200)
	request("GET", "documents/4", "", nil, 404)
	request("PUT", "documents/4/permission", hide, cookie, 200)
	request("PUT", "documents/2/permission", show, cookie, 200)
	checkChapters("books/public?username=owner", nil, 1, 2, 3)
	checkChapters("documents/recent", nil, 1, 3, 2)
	request("GET", "documents/4", "", nil, 404)
	request("PUT", "documents/4/permission", show, cookie, 200)
	request("GET", "documents/4", "", nil, 200)
	if err := tx.Exec("UPDATE documents SET created_at = now() - interval '2 days' WHERE id IN (1, 3)").Error; err != nil {
		t.Fatal(err)
	}
	checkChapters("documents/recent", nil, 4, 2, 3, 1)

	// 两次翻页都落在同一时间创建的多篇文档之间，按 ID 继续翻页。
	if err := tx.Exec(`INSERT INTO documents (user_id, book_id, title, created_at)
		SELECT 1, 1, CASE WHEN n = 1 THEN '教程 Go%_示例' ELSE 'GoX' END, CASE WHEN n > 6 THEN now() ELSE now() - interval '2 days' END
		FROM generate_series(1, 17) AS n`).Error; err != nil {
		t.Fatal(err)
	}
	cursor := checkChapters("documents/recent", nil, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12)
	request("POST", "documents", `{"bookId":1,"title":"Go%X GoX_","content":"Go%_"}`, cookie, 201)
	cursor = checkChapters("documents/recent?cursor="+url.QueryEscape(cursor), nil, 11, 4, 2, 10, 9, 8, 7, 6, 5, 3)
	if checkChapters("documents/recent?cursor="+url.QueryEscape(cursor), nil, 1) != "" {
		t.Fatal("「最近」列表末页仍返回游标")
	}
	checkChapters("documents/recent?q="+url.QueryEscape("go%_"), nil, 5)
	cursor = checkChapters("documents/recent?q=go", nil, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13)
	checkChapters("documents/recent?q=go&cursor="+url.QueryEscape(cursor), nil, 12, 11, 10, 9, 8, 7, 6, 5)
	cursor = checkChapters(edited+"&q=go", cookie, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13)
	checkChapters(edited+"&q=go&cursor="+url.QueryEscape(cursor), cookie, 12, 11, 10, 9, 8, 7, 6, 5)
	request("GET", "documents/recent?cursor=invalid", "", nil, 422)
	request("GET", "documents/recent?cursor=,1", "", nil, 422)

	func() {
		t.Setenv("DOGECLOUD_ACCESS_KEY", "access")
		t.Setenv("DOGECLOUD_SECRET_KEY", "secret")
		t.Setenv("DOGECLOUD_BUCKET", "wiki")
		t.Setenv("DOGECLOUD_PUBLIC_URL", "https://cdn.example.com")
		t.Setenv("DOGECLOUD_CDN_AUTH_KEY", "DogeCloudCDNTestDogeCloudCDNTest")
		store := assetStore{}
		oldHandler, oldTransport := handler, http.DefaultTransport
		defer func() { handler, http.DefaultTransport = oldHandler, oldTransport }()
		http.DefaultTransport = store
		handler, _ = newHandler(tx, admin, client)
		checkAssetScopes(t, store, cookie, request)
		checkImportAssets(t, cookie, request, checkHTML)
		checkCleanup(t, tx, cookie, request)
	}()
	checkDuplicateDocument(t, cookie, request, checkHTML)
	checkSections(t, cookie, request)
	request("POST", "books", `{"categoryId":1,"path":"default","title":"默认公开","cover":"","description":"","position":0}`, cookie, 201)
	request("GET", "books/default?username=owner", "", nil, 200)
	// 预期的外键冲突会中止测试事务，回到保存点后继续检查会话。
	if err := tx.SavePoint("before_delete").Error; err != nil {
		t.Fatal(err)
	}
	request("DELETE", "categories/1", "", cookie, 409)
	if err := tx.RollbackTo("before_delete").Error; err != nil {
		t.Fatal(err)
	}
	request("POST", "auth/logout", "", cookie, 204)
	handler = first
	request("POST", "categories", category, cookie, 401)
	checkPasswordLogin(t, tx, request, func() { handler, _ = newHandler(tx, testAuth(t, tx), client) })
}
