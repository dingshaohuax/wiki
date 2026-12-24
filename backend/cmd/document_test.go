package main

import (
	"crypto/rand"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"github.com/dingshaohuax/wiki/backend/internal/platform/database"
)

func TestProfilePreview(t *testing.T) {
	page := parsePage([]byte(`<html><head><title>Wiki</title></head><body><div id="root"></div></body></html>`))
	profile := library.Profile{Username: "author", ProfileDraft: library.ProfileDraft{
		Nickname: "张 & 李", Bio: "</script><script>alert(1)</script>", Avatar: "/api/assets/profile-avatar/1-face.webp",
		Banner: "https://example.com/banner?a=1&b=2",
	}}
	for _, enabled := range []bool{false, true} {
		res := httptest.NewRecorder()
		page.render(res, http.StatusOK, pageData{Profile: &profile, Guestbook: enabled})
		tag := `<script id="profile-data" type="application/json" data-guestbook="` + strconv.FormatBool(enabled) + `">`
		_, rest, ok := strings.Cut(res.Body.String(), tag)
		payload, _, closed := strings.Cut(rest, "</script>")
		var got library.Profile
		if !ok || !closed || json.Unmarshal([]byte(payload), &got) != nil || got != profile {
			t.Fatalf("首屏公开资料或留言板开关错误：%s", res.Body)
		}
	}
}

func TestDocumentSEO(t *testing.T) {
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
	if err := library.Init(tx, "wiki_test_"+rand.Text()); err != nil {
		t.Fatal(err)
	}
	if err := tx.Exec(`
		INSERT INTO users (id, is_admin, email, username) VALUES (1, true, 'admin@example.com', 'owner');
		INSERT INTO categories(user_id, name) VALUES (1, '开发');
		INSERT INTO books(user_id, category_id, title, path, visible) VALUES
			(1, 1, '前端开发手册', 'vue', true), (1, 1, '内部手册', 'private', false), (1, 1, '其他', 'other', true);
		INSERT INTO documents(user_id, book_id, parent_id, slug, title, content, html, visible) VALUES
			(1, 1, NULL, '入门', 'Vue & Go', E'**公开正文**\n\n<script>alert(1)</script>\n\n[链接](javascript:alert(1))',
				'<p id="cached"><strong>公开正文</strong></p>', true),
			(1, 1, NULL, 'hidden', '内部章节', '内部正文', '<p>内部正文</p>', false),
			(1, 1, 2, NULL, '内部子章节', '内部正文', '<p>内部正文</p>', true),
			(1, 2, NULL, NULL, '内部草稿', '内部正文', '<p>内部正文</p>', true),
			(1, 1, NULL, NULL, '新文档', E'![](/logo.svg)\n\n图片后的第一段', '<p><img src="/logo.svg" alt=""></p><p>图片后的第一段</p>', true)`).Error; err != nil {
		t.Fatal(err)
	}

	// 开发模式从 Vite 读取模板，生产模式使用打包的 index.html。
	vite := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/index.html" || r.Header.Get("Cookie") != "" {
			t.Errorf("不正确的模板请求 %s", r.URL)
		}
		w.Write([]byte(`<html><head><link rel="icon" href="/logo.svg" /><title>Wiki</title><script type="module" src="/@vite/client"></script></head>
			<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`))
	}))
	defer vite.Close()
	t.Setenv("UI_PORT", strconv.Itoa(vite.Listener.Addr().(*net.TCPAddr).Port))
	mux := http.NewServeMux()
	registerWeb(mux, tx, true)
	get := func(path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Host = "wiki.example.com"
		req.AddCookie(&http.Cookie{Name: "test", Value: "private"})
		req.Header.Set("X-Forwarded-Proto", "https")
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		return res
	}
	slug := url.PathEscape("入门")
	if res := get("/owner"); res.Code != http.StatusOK || !strings.Contains(res.Body.String(), "<title>owner · Wiki</title>") ||
		!strings.Contains(res.Body.String(), `id="profile-data" type="application/json" data-guestbook="true"`) {
		t.Fatal("没有设置昵称时个人主页应显示用户名")
	}
	res := get("/guestbook/owner?atk_comment=3")
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), "<title>owner的留言板 · Wiki</title>") ||
		!strings.Contains(res.Body.String(), `rel="canonical" href="https://wiki.example.com/guestbook/owner"`) {
		t.Errorf("个人留言板应使用作者的标题和独立地址：%d %s", res.Code, res.Body)
	}
	for _, path := range []string{"/guestbook/missing", "/guestbook/01", "/guestbook/2"} {
		if get(path).Code != http.StatusNotFound {
			t.Errorf("无效或不存在的留言板地址 %s 应返回 404", path)
		}
	}
	res = get("/guestbook/1?atk_comment=3&atk_notify_key=a%2Bb&other=ignore")
	if loc := res.Header().Get("Location"); res.Code != http.StatusFound || res.Header().Get("Cache-Control") != "no-store" ||
		loc != "/guestbook/owner?atk_comment=3&atk_notify_key=a%2Bb" || get(loc).Code != http.StatusOK {
		t.Fatalf("留言板通知应携带通知参数跳转到作者的当前地址，得到 %d %s", res.Code, loc)
	}
	for _, path := range []string{"/owner/vue/1?atk_comment=3", "/owner/vue/" + slug} {
		res := get(path)
		body := res.Body.String()
		if res.Code != http.StatusOK || res.Header().Get("Cache-Control") != "no-store" || strings.Count(body, "<title>") != 1 {
			t.Fatalf("GET %s 返回 %d，页面标题异常：%s", path, res.Code, body)
		}
		for _, want := range []string{
			"<title>Vue &amp; Go · 前端开发手册 · Wiki</title>", `name="description" content="公开正文"`,
			`<link rel="icon" href="/logo.svg">`, `id="site-settings"`,
			`rel="canonical" href="https://wiki.example.com/owner/vue/` + slug + `"`,
			`<html data-initial-article`, `id="root"`, `type="module"`, "<article", `<h1 class="reader-title">Vue &amp; Go</h1>`,
			`<div class="initial-body"><p id="cached"><strong>公开正文</strong></p>`,
		} {
			if !strings.Contains(body, want) {
				t.Errorf("GET %s 缺少 %s", path, want)
			}
		}
		if strings.Contains(body, "<script>alert") || strings.Contains(body, `href="javascript:`) {
			t.Errorf("GET %s 输出了不安全的 Markdown 内容", path)
		}
		_, script, _ := strings.Cut(body, `<script id="initial-document" type="application/json">`)
		data, _, _ := strings.Cut(script, "</script>")
		var doc library.Document
		if err := json.Unmarshal([]byte(data), &doc); err != nil || doc.ID != 1 || doc.Version != 1 ||
			!strings.Contains(doc.Content, "<script>alert(1)</script>") {
			t.Errorf("GET %s 首屏数据未能还原原始文档：%s", path, data)
		}
	}
	// 独立阅读直达页保留分享预览和静态正文，不暴露手册或相邻章节。
	article := get("/article/1?from=chat")
	html := article.Body.String()
	if article.Code != http.StatusOK || article.Header().Get("Cache-Control") != "no-store" ||
		article.Header().Get("X-Robots-Tag") != "noindex" ||
		!strings.Contains(html, "<title>Vue &amp; Go · Wiki</title>") ||
		!strings.Contains(html, `rel="canonical" href="https://wiki.example.com/article/1"`) ||
		!strings.Contains(html, "<strong>公开正文</strong>") {
		t.Errorf("独立阅读页缺少当前文档信息：%d %s", article.Code, html)
	}
	for _, unexpected := range []string{"前端开发手册", "/owner/vue", "新文档", "内部章节", "initial-document"} {
		if strings.Contains(html, unexpected) {
			t.Errorf("独立阅读首屏不应包含 %q", unexpected)
		}
	}
	numbered := get("/owner/vue/5?from=recent").Body.String()
	if !strings.Contains(numbered, `rel="canonical" href="https://wiki.example.com/owner/vue/5"`) ||
		!strings.Contains(numbered, `name="description" content="图片后的第一段"`) {
		t.Errorf("未设置 Slug 时应使用数字链接并跳过开头的图片：%s", numbered)
	}
	if !strings.Contains(numbered, `<p><img src="/logo.svg" alt=""></p><p>图片后的第一段</p>`) {
		t.Errorf("未输出保存的首屏图片和正文：%s", numbered)
	}
	if err := tx.Exec("UPDATE documents SET parent_id = 1 WHERE id = 5").Error; err != nil {
		t.Fatal(err)
	}
	if child := get("/article/5?root=1"); child.Code != 200 || !strings.Contains(child.Body.String(), "图片后的第一段") {
		t.Errorf("分享范围内的公开子文档应保留静态正文：%d %s", child.Code, child.Body)
	}
	if err := tx.Exec("UPDATE documents SET parent_id = NULL WHERE id = 5").Error; err != nil {
		t.Fatal(err)
	}
	if moved := get("/article/5?root=1"); moved.Code != 404 || strings.Contains(moved.Body.String(), "图片后的第一段") {
		t.Errorf("移出分享范围后，原链接不应返回静态正文：%d %s", moved.Code, moved.Body)
	}
	// 确认修改配置无需重启。标题、链接及脚本数据各自按所在的 HTML 上下文转义。
	site := library.SiteSettings{
		Name: "丁 & 丙", Brand: "</script><script>x",
		Icon: "https://example.org/icon.png?a=1&b=2",
	}
	site.RequireApproval = true
	if err := tx.Where("singleton").Updates(&site).Error; err != nil {
		t.Fatal(err)
	}
	for path, title := range map[string]string{
		"/owner/vue/1": "Vue &amp; Go · 前端开发手册", "/article/1": "Vue &amp; Go", "/owner/vue/hidden": "手册",
	} {
		body := get(path).Body.String()
		head, _, _ := strings.Cut(body, "</head>")
		_, script, _ := strings.Cut(head, `<script id="site-settings" type="application/json">`)
		data, _, _ := strings.Cut(script, "</script>")
		var got library.SiteSettings
		if !strings.Contains(head, "<title>"+title+" · 丁 &amp; 丙</title>") ||
			strings.Count(head, `rel="icon"`) != 1 || !strings.Contains(head, `href="https://example.org/icon.png?a=1&amp;b=2"`) ||
			strings.Contains(body, site.Brand) || json.Unmarshal([]byte(data), &got) != nil || got != site {
			t.Errorf("GET %s 站点设置渲染错误：%s", path, head)
		}
	}
	// 未取得前端模板时，直接显示静态正文，不进入阅读器的启动流程。
	static := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/owner/vue/1", nil)
	req.SetPathValue("username", "owner")
	req.SetPathValue("path", "vue")
	req.SetPathValue("id", "1")
	parsePage(nil).documentHandler(tx, false)(static, req)
	if body := static.Body.String(); static.Code != http.StatusOK || strings.Contains(body, "data-initial-article") ||
		strings.Contains(body, "initial-document") || !strings.Contains(body, "<strong>公开正文</strong>") {
		t.Errorf("独立阅读页异常：%s", body)
	}
	var untouched bool
	if err := tx.Raw(`SELECT html LIKE '<p id="cached">%' AND version = 1 FROM documents WHERE id = 1`).Scan(&untouched).Error; err != nil || !untouched {
		t.Fatalf("访问文档不应回写数据库：%v", err)
	}
	if err := tx.Exec("UPDATE documents SET visible = false, view_pwd = 'locked' WHERE id = 5").Error; err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		"/owner/vue/hidden", "/owner/vue/3", "/owner/private/4", "/owner/other/1", "/owner/vue/missing", "/owner/vue/01",
		"/article/5", "/article/2", "/article/3", "/article/4", "/article/01", "/article/missing", "/article/999",
	} {
		res := get(path)
		body := res.Body.String()
		if res.Code != http.StatusNotFound || !strings.Contains(res.Header().Get("X-Robots-Tag"), "noindex") ||
			!strings.Contains(body, `id="root"`) || !strings.Contains(body, `type="module"`) ||
			strings.Contains(body, "<html data-initial-article") || strings.Contains(body, "<article") ||
			strings.Contains(body, "内部") || strings.Contains(body, "公开正文") {
			t.Errorf("GET %s 应返回禁止索引且不含文档内容的 404 前端页面，实际 %d：%s", path, res.Code, body)
		}
	}
	// 两位作者即使同昵称、同手册路径、同章节 Slug，链接也要指向各自的文档。
	if err := tx.Exec(`
		UPDATE users SET nickname = '丁 & 丁', bio = '生活 <笔记>' WHERE id = 1;
		INSERT INTO users (email, username, nickname) VALUES ('test@example.com', 'apix', '丁 & 丁');
		INSERT INTO categories (user_id, name) VALUES (2, '开发');
		INSERT INTO books (user_id, category_id, title, path) VALUES (2, 2, '同名手册', 'vue');
		INSERT INTO documents (user_id, book_id, title, content, html, slug) VALUES (2, 4, '另一篇', '独立正文', '<p>独立正文</p>', '入门');
	`).Error; err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string][]string{
		"/owner?category=1": {"<title>丁 &amp; 丁 · 丁 &amp; 丙</title>", `name="description" content="生活 &lt;笔记&gt;"`, `href="https://wiki.example.com/owner"`},
		"/owner/vue":        {"<title>前端开发手册 · 丁 &amp; 丙</title>", `href="https://wiki.example.com/owner/vue"`},
		"/apix/vue":         {"<title>同名手册 · 丁 &amp; 丙</title>", `href="https://wiki.example.com/apix/vue"`},
		"/owner/vue/1":      {"公开正文", `href="https://wiki.example.com/owner/vue/` + slug + `"`},
		"/apix/vue/" + slug: {"独立正文", `href="https://wiki.example.com/apix/vue/` + slug + `"`},
	} {
		res := get(path)
		body := res.Body.String()
		for _, text := range want {
			if res.Code != http.StatusOK || !strings.Contains(body, text) || strings.Contains(body, "admin@example.com") || strings.Contains(body, "test@example.com") {
				t.Fatalf("GET %s 公开元数据错误，期望 %s，状态码 %d", path, text, res.Code)
			}
		}
	}
	for _, path := range []string{"/missing", "/apix/vue/1", "/owner/vue/6", "/owner/private/4", "/owner/vue/5"} {
		res := get(path)
		if res.Code != http.StatusNotFound || res.Header().Get("X-Robots-Tag") != "noindex" || strings.Contains(res.Body.String(), "<article") {
			t.Errorf("GET %s 不应显示不存在或受限的内容", path)
		}
	}
	if res := get("/guestbook/2"); res.Code != http.StatusFound || res.Header().Get("Location") != "/guestbook/apix" {
		t.Errorf("成员的数字留言板键应跳转到本人地址，得到 %d %s", res.Code, res.Header().Get("Location"))
	}
	if res := get("/owner/private"); res.Code != 200 || res.Header().Get("X-Robots-Tag") != "noindex" || strings.Contains(res.Body.String(), "内部手册") {
		t.Fatal("隐藏手册应只返回前端入口")
	}
	// 从手册移出后，永久地址成为唯一公开正文。原手册路径和编辑链接不能被收录。
	if err := tx.Exec("UPDATE documents SET book_id = NULL, slug = NULL WHERE id = 6").Error; err != nil {
		t.Fatal(err)
	}
	standalone := get("/article/6")
	if standalone.Code != 200 || standalone.Header().Get("X-Robots-Tag") != "" ||
		!strings.Contains(standalone.Body.String(), `rel="canonical" href="https://wiki.example.com/article/6"`) ||
		!strings.Contains(standalone.Body.String(), "独立正文") ||
		get("/article/6?edit=1").Header().Get("X-Robots-Tag") != "noindex" || get("/apix/vue/6").Code != 404 {
		t.Fatal("文档移出手册后未正确切换收录地址")
	}
}
