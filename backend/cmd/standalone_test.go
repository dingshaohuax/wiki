package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"github.com/dingshaohuax/wiki/backend/internal/platform/database"
)

// 从空知识库写第一篇，到分类、入册、移出，始终使用同一文档和附件。
func TestStandaloneDocument(t *testing.T) {
	dsn := os.Getenv("TEST_PGSQL_PARAMS")
	if dsn == "" {
		t.Skip("未配置 TEST_PGSQL_PARAMS")
	}
	t.Setenv("PGSQL_PARAMS", dsn)
	db, closeDB, err := database.OpenPostgres()
	if err != nil {
		t.Fatal(err)
	}
	defer closeDB()
	tx := db.Begin()
	defer tx.Rollback()
	if err := library.Init(tx, testSchema); err != nil {
		t.Fatal(err)
	}
	t.Setenv("USER_EMAIL", "admin@example.com")
	t.Setenv("USER_USERNAME", "owner")
	t.Setenv("AUTH_LOG_CODE", "true")
	t.Setenv("REDIS_ADDR", "")
	t.Setenv("DOGECLOUD_ACCESS_KEY", "test")
	t.Setenv("DOGECLOUD_SECRET_KEY", "test")
	t.Setenv("DOGECLOUD_BUCKET", "wiki")
	t.Setenv("DOGECLOUD_PUBLIC_URL", "https://cdn.example.com")
	t.Setenv("DOGECLOUD_CDN_AUTH_KEY", "DogeCloudCDNTestDogeCloudCDNTest")
	const file = assetHash + "_20000101-000000_note.png"
	const asset = "/api/assets/doc-1/" + file
	store := &cleanupStore{assetStore: assetStore{"users/1/assets/" + file: "png"}}
	before := http.DefaultTransport
	defer func() { http.DefaultTransport = before }()
	http.DefaultTransport = store
	handler, _ := newHandler(tx, testAuth(t, tx), nil)
	request := testRequests(t, &handler)
	author := loginWithCode(t, request)
	expect := func(path string, cookie *http.Cookie, fragment string, want bool) {
		t.Helper()
		body := request("GET", path, "", cookie, 200).Body.String()
		if strings.Contains(body, fragment) != want {
			t.Fatalf("%s 应包含 %q = %v，得到 %s", path, fragment, want, body)
		}
	}
	const draft = `{"title":"独立笔记","content":""}`
	const catalog = "library?username=owner"
	const article = "articles/1"
	const placement = "documents/1/placement"
	const permission = "documents/1/permission"
	const publish = `{"permission":"public"}`
	request("POST", "documents", draft, nil, 401)
	var doc library.Document
	res := request("POST", "documents", draft, author, 201)
	if json.Unmarshal(res.Body.Bytes(), &doc) != nil || doc.Visible || doc.ID != 1 || doc.BookID != 0 || doc.CategoryID != 0 || doc.Version != 1 {
		t.Fatalf("新建独立文档错误 %s", res.Body)
	}
	request("PUT", "documents/1", `{"title":"独立笔记","content":"正文 ![](`+asset+`)","version":1}`, author, 200)
	request("GET", article, "", nil, 404)
	request("GET", asset, "", nil, 404)
	request("GET", asset, "", author, 302)
	expect(catalog, author, "独立笔记", true)
	expect(catalog, nil, "独立笔记", false)
	expect(article, author, `"canEdit":true`, true)
	expect("documents/recent?username=owner&edited=true", author, "独立笔记", true)
	if scan := request("POST", "admin/cleanup/scan", "", author, 200); !strings.Contains(scan.Body.String(), `"used":1`) {
		t.Fatalf("误清理私密文档附件 %s", scan.Body)
	}
	request("POST", "categories", `{"name":"随笔","description":"","cover":""}`, author, 201)
	request("POST", "documents", `{"title":"错误","content":"","bookId":1,"categoryId":1}`, author, 422)
	request("POST", "documents", `{"title":"错误","content":"","parentId":1}`, author, 422)
	request("PUT", placement, `{"categoryId":1,"version":1}`, author, 409)
	request("PUT", placement, `{"categoryId":1,"version":2}`, author, 200)
	expect(article, author, `"categoryName":"随笔"`, true)
	expect(catalog, nil, "随笔", false)
	const summary = catalog + "&view=summary"
	expect(summary, author, `"stats":{"categories":1,"books":0,"documents":1}`, true)
	expect(summary, author, "独立笔记", false)
	expect(summary, nil, `"stats":{"categories":0,"books":0,"documents":0}`, true)
	expect(catalog+"&view=locations", author, "随笔", true)
	expect(catalog+"&view=locations", author, "独立笔记", false)
	request("PUT", permission, `{"permission":"password","password":"reader"}`, author, 200)
	expect(catalog, nil, "随笔", true)
	expect(article, nil, `"locked"`, true)
	expect(article, nil, "正文", false)
	request("GET", asset, "", nil, 404)
	password := sessionCookie(t, request("POST", "documents/1/unlock", `{"password":"reader"}`, nil, 204))
	expect(article, password, asset, true)
	request("GET", asset, "", password, 302)
	request("PUT", permission, publish, author, 200)
	expect("library", nil, `"username":"owner"`, true)
	expect("documents/recent", nil, "独立笔记", true)
	expect("documents/recent", nil, `"categoryName":"随笔"`, true)
	expect("rankings", nil, `"books":[]`, true)
	expect("rankings", nil, "独立笔记", true)
	if loc := request("GET", "/doc/1?atk_comment=1", "", nil, 302).Header().Get("Location"); loc != "/article/1?atk_comment=1" {
		t.Fatalf("错误的评论链接 %s", loc)
	}
	request("GET", article+"?root=2", "", nil, 404)
	request("GET", asset, "", nil, 302)
	if page, err := library.PublicArticlePage(tx, "1", ""); err != nil || page.BookID != 0 || !strings.Contains(page.HTML, asset) {
		t.Fatalf("独立文档快照 %+v %v", page, err)
	}
	const book = `{"title":"手册","description":"","cover":"","path":"guide","position":0}`
	request("POST", "books", book, author, 201)
	expect("books/guide?username=owner", nil, `"categoryId":0`, true)
	request("PUT", placement, `{"categoryId":1,"bookId":1,"version":3,"expectedTargetPermission":"public"}`, author, 422)
	request("PUT", placement, `{"bookId":1,"version":3}`, author, 422)
	request("PUT", placement, `{"bookId":1,"version":3,"expectedTargetPermission":"public"}`, author, 200)
	// 另一个窗口仍把它当作独立文档。省略或伪造归属不能跳过检查。
	request("DELETE", "documents/1", "", author, 422)
	request("DELETE", "documents/1?expectedBookId=-1", "", author, 422)
	request("DELETE", "documents/1?expectedBookId=0", "", author, 409)
	expect("books/guide?username=owner", nil, "独立笔记", true)
	expect(catalog, nil, `"standalone":[]`, true)
	expect("documents/recent", nil, "随笔", false)
	expect(article, nil, asset, true)
	if loc := request("GET", "/doc/1", "", nil, 302).Header().Get("Location"); loc != "/owner/guide/1" {
		t.Fatalf("入册后评论跳转 %s", loc)
	}
	request("PUT", "books/1/permission", `{"permission":"hidden"}`, author, 200)
	expect(catalog+"&view=locations", author, "guide", true)
	expect(catalog+"&view=locations", nil, "guide", false)
	expect(summary, author, `"stats":{"categories":1,"books":1,"documents":1}`, true)
	expect(summary, nil, `"stats":{"categories":0,"books":0,"documents":0}`, true)
	request("GET", article, "", nil, 404)
	request("GET", asset, "", nil, 404)
	expect("documents/recent", nil, "独立笔记", false)
	request("PUT", placement, `{"version":4}`, author, 409)
	// 另一窗口看到的本文权限已失效，不能直接放宽访问。
	request("PUT", placement, `{"version":4,"access":"public","expectedPermission":"password"}`, author, 409)
	request("PUT", placement, `{"version":4,"access":"hidden","expectedPermission":"public"}`, author, 200)
	request("DELETE", "documents/1?expectedBookId=1&cascade=true", "", author, 409)
	request("PUT", permission, `{"permission":"public","expectedBookId":1,"expectedParentId":0}`, author, 409)
	request("GET", article, "", nil, 404)
	request("GET", asset, "", nil, 404)
	expect(article, author, asset, true)
	request("DELETE", "books/1?expectedDocumentCount=0", "", author, 204)
	request("PUT", permission, `{"permission":"public","expectedBookId":0,"expectedParentId":0}`, author, 200)
	request("GET", asset, "", nil, 302)
	expect(article, nil, asset, true)
	if len(store.assetStore) != 1 || len(store.deleted) != 0 {
		t.Fatal("移动不应写入或删除云端对象")
	}
	request("DELETE", "documents/1?expectedBookId=0", "", author, 204)
	request("GET", article, "", author, 404)

	// 其他作者的文档、手册和分类即使知道编号也不可用。
	if err := tx.Exec(`INSERT INTO users(username,email) VALUES ('writer','writer@example.com');
		INSERT INTO books(user_id,path,title) VALUES (2,'guide','另一本书');
		INSERT INTO categories(user_id,name) VALUES(2,'其他分类');
		INSERT INTO documents(user_id,title,visible) VALUES(2,'私人文档',false)`).Error; err != nil {
		t.Fatal(err)
	}
	request("GET", "articles/2", "", author, 404)
	request("PUT", "documents/2/placement", `{"version":1}`, author, 404)
	res = request("POST", "documents", draft, author, 201)
	if err := json.Unmarshal(res.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("documents/%d/placement", doc.ID)
	request("PUT", path, `{"version":1,"bookId":2,"expectedTargetPermission":"public"}`, author, 404)
	request("PUT", path, `{"version":1,"categoryId":2}`, author, 409)

	// 公开手册里的隐藏祖先也会限制后代。先移出叶文档，明确确认后才能解除继承。
	if err := tx.Exec(`INSERT INTO books(id, user_id, path, title) VALUES (10, 1, 'tree', '测试目录'), (20, 1, 'notes', '笔记');
		INSERT INTO documents(id, user_id, book_id, parent_id, title, visible) VALUES
		(11, 1, 10, NULL, '隐藏上级', false), (12, 1, 10, 11, '父文档', true), (13, 1, 10, 12, '叶文档', true)`).Error; err != nil {
		t.Fatal(err)
	}
	request("PUT", "documents/12/placement", `{"version":1,"access":"hidden"}`, author, 409)
	request("PUT", "documents/13/placement", `{"version":1}`, author, 409)
	// 旧弹窗提示目标手册已隐藏。另一窗口公开手册后，不可按原确认将本文公开。
	request("PUT", "books/20/permission", `{"permission":"hidden"}`, author, 200)
	request("PUT", "books/20/permission", publish, author, 200)
	request("PUT", "documents/13/placement", `{"bookId":20,"version":1,"access":"public","expectedPermission":"public","expectedTargetPermission":"hidden"}`, author, 409)
	request("GET", "articles/13", "", nil, 404)
	request("PUT", "documents/13/placement", `{"version":1,"access":"public","expectedPermission":"public"}`, author, 200)
	request("PUT", "documents/13/placement", `{"version":2,"access":"hidden","categoryId":2}`, author, 409)
	expect("articles/13", nil, "叶文档", true)
	request("PUT", "documents/12/placement", `{"version":1,"access":"password"}`, author, 422)
	request("GET", "articles/12", "", nil, 404)
	request("PUT", "documents/12/placement", `{"version":1,"access":"password","password":"note","categoryId":1}`, author, 200)
	// 旧窗口不能删除新移入文档的手册，也不能从原手册修改该文档的链接或级联删除它。
	request("PUT", "documents/11/placement", `{"bookId":20,"version":1,"expectedTargetPermission":"public"}`, author, 200)
	request("PUT", "documents/11", `{"title":"笔记","content":"移动后的正文","version":2}`, author, 200)
	request("DELETE", "books/20", "", author, 422)
	request("DELETE", "books/20?expectedDocumentCount=-1", "", author, 422)
	request("DELETE", "books/20?expectedDocumentCount=0", "", author, 409)
	request("PUT", "documents/11/slug", `{"slug":"notes","expectedBookId":20}`, author, 200)
	request("PUT", "documents/11/slug", `{"slug":"stale"}`, author, 422)
	request("PUT", "documents/11/slug", `{"slug":"stale","expectedBookId":10}`, author, 409)
	expect("documents/11", author, `"slug":"notes"`, true)
	request("DELETE", "documents/11?expectedBookId=10&cascade=true", "", author, 409)
	expect("documents/11", author, "移动后的正文", true)
	request("DELETE", "documents/11?expectedBookId=20", "", author, 204)
	expect("articles/12", nil, `"locked"`, true)
	read := sessionCookie(t, request("POST", "documents/12/unlock", `{"password":"note"}`, nil, 204))
	expect("articles/12", read, "父文档", true)
	copyResponse := request("POST", "documents/12/duplicate", `{"version":2,"content":""}`, author, 201)
	var result library.DuplicateResult
	if json.Unmarshal(copyResponse.Body.Bytes(), &result) != nil || result.Document.CategoryID != 1 || result.Document.BookID != 0 ||
		result.Document.Visible || result.Document.PasswordProtected || result.Document.ID == 12 {
		t.Fatalf("独立文档副本未保留分类或未隐藏 %s", copyResponse.Body)
	}
}
