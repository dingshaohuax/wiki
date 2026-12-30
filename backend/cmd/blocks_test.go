package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
)

func TestDocumentBlocks(t *testing.T) {
	tx := testSite(t)
	t.Setenv("DOGECLOUD_ACCESS_KEY", "")
	if err := tx.Exec(`INSERT INTO users (email, username, nickname, disabled, session_version) VALUES
		('member@example.com', 'writer', '作者', false, 'v1'),
		('other@example.com', 'owner2', '读者', false, 'v2'),
		('disabled@example.com', 'owner3', '停用', true, 'v3')`).Error; err != nil {
		t.Fatal(err)
	}
	handler, _ := newHandler(tx, testAuth(t, tx), nil)
	request := testRequests(t, &handler)
	admin := loginWithCode(t, request)
	writer := loginAs(t, request, "member@example.com")
	reader := loginAs(t, request, "other@example.com")
	request("GET", "block-users?q=own", "", nil, 401)
	users := request("GET", "block-users?q=OWN", "", writer, 200).Body.String()
	if !strings.Contains(users, "owner2") || !strings.Contains(users, "读者") ||
		strings.Contains(users, "owner3") || strings.Contains(users, "email") {
		t.Fatalf("用户名搜索结果不正确：%s", users)
	}
	const doc = "documents/1"
	const path = doc + "/blocks"
	const privateID = "11111111-1111-4111-8111-111111111111"
	const passwordID = "22222222-2222-4222-8222-222222222222"
	const usersID = "33333333-3333-4333-8333-333333333333"
	const unlock = path + "/" + passwordID + "/unlock"
	const asset = "/api/assets/doc-1/" + assetHash + "_20261215-173025_test.png"
	const content = " \t:::secret{" + privateID + "}\t \r\n\r\n公开内容\n\n:::secret{" + passwordID + "}\n\n:::secret{" + usersID + "}"
	const secret = "## 密码内容\n\n| A | B |\n|---|---|\n| 1 | 2 |"
	blocks := []library.BlockDraft{
		{ID: privateID, Content: "私密内容 ![](" + asset + ")", Permission: "hidden"},
		{ID: passwordID, Content: secret, Password: "block-secret", Permission: "password"},
		{ID: usersID, Content: "指定内容", Permission: "users", UserIDs: []int64{3}},
	}
	payload := func(version int64) string {
		t.Helper()
		data, err := json.Marshal(library.EditDocument{
			DocumentDraft: library.DocumentDraft{Title: "测试", Content: content},
			Blocks:        blocks, Version: version,
		})
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	request("POST", "documents", `{"title":"测试","content":"初稿"}`, writer, 201)
	request("PUT", doc, payload(1), admin, 409)
	saved := request("PUT", doc, payload(1), writer, 200)
	var result library.Document
	if err := json.Unmarshal(saved.Body.Bytes(), &result); err != nil || result.Content != content {
		t.Fatalf("保存时改变了正文或占位符周围的空白：%q %v", result.Content, err)
	}
	request("PUT", doc, payload(1), writer, 409)
	request("GET", path, "", writer, 404) // 不再单独读取加密块。
	request("GET", doc, "", reader, 404)
	request("POST", unlock, `{"password":"block-secret"}`, nil, 404)
	request("GET", asset, "", nil, 404)

	// 两个入口都直接返回完整的 Markdown，元数据中不再重复正文。
	read := func(cookie *http.Cookie, version int64, count int) library.Document {
		t.Helper()
		res := request("GET", doc, "", cookie, 200)
		var got library.Document
		if err := json.Unmarshal(res.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		article := request("GET", "articles/1", "", cookie, 200)
		var view library.ArticleView
		if err := json.Unmarshal(article.Body.Bytes(), &view); err != nil || !reflect.DeepEqual(view.Article, &got) {
			t.Fatalf("独立阅读与正文不一致：%s %s", article.Body, res.Body)
		}
		if got.Version != version || len(got.Blocks) != count {
			t.Fatalf("块列表或版本不正确：%s", res.Body)
		}
		for _, response := range []string{res.Body.String(), article.Body.String()} {
			if strings.Contains(response, "block-secret") || strings.Contains(response, "$2") ||
				strings.Count(response, `"content":`) != 1 || strings.Contains(response, ":::secret{"+privateID) {
				t.Fatalf("响应中重复返回正文或泄露内部字段：%s", response)
			}
		}
		if res.Header().Get("Cache-Control") != "no-store" || article.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("文档响应应禁止缓存")
		}
		return got
	}
	own := read(writer, 2, 3)
	const passwordOpening = `:::secret{id="` + passwordID + `"}`
	const lockedBlock = passwordOpening + "\n\n:::"
	if !strings.Contains(own.Content, blocks[0].Content) || !strings.Contains(own.Content, passwordOpening+"\n"+secret+"\n:::") ||
		len(own.Blocks[2].Users) != 1 || own.Blocks[2].Users[0].Username != "owner2" {
		t.Fatalf("作者没有获得完整的块和授权信息：%+v", own)
	}
	request("PUT", doc+"/permission", `{"permission":"public"}`, writer, 200)
	for _, cookie := range []*http.Cookie{nil, admin} {
		locked := read(cookie, 2, 1)
		if locked.Blocks[0].ID != passwordID || !locked.Blocks[0].Locked ||
			locked.Content != "公开内容\n\n"+lockedBlock+"\n\n" {
			t.Fatalf("匿名读者或站长获得未授权的块正文或引用：%+v", locked)
		}
	}
	for _, uri := range []string{doc, "articles/1", "documents/recent"} {
		body := request("GET", uri, "", nil, 200).Body.String()
		if strings.Contains(body, "私密内容") || strings.Contains(body, "密码内容") ||
			strings.Contains(body, "指定内容") || strings.Contains(body, asset) ||
			(uri == "documents/recent" && strings.Contains(body, ":::secret{")) {
			t.Fatalf("%s 泄露受限内容或摘要中显示了占位符：%s", uri, body)
		}
	}
	page, err := library.PublicArticlePage(tx, "1", "")
	if err != nil || strings.Contains(page.HTML, ":::secret{") || page.Description() != "公开内容" {
		t.Fatalf("首屏 HTML 或摘要展示了占位符：%s %v", page.HTML, err)
	}
	request("GET", asset, "", nil, 503) // 附件随文档可读，测试未配置文件服务。
	allowed := read(reader, 2, 2)
	if !strings.Contains(allowed.Content, "指定内容") || strings.Contains(allowed.Content, privateID) ||
		allowed.Blocks[1].Locked || len(allowed.Blocks[1].Users) != 0 {
		t.Fatal("获准用户未读到内容，或看到了授权名单")
	}
	request("PUT", doc, payload(2), reader, 409)
	request("POST", path+"/"+usersID+"/unlock", `{"password":"block-secret"}`, nil, 404)
	request("POST", unlock, `{"password":"wrong"}`, nil, 403)
	token := sessionCookie(t, request("POST", unlock, `{"password":"block-secret"}`, nil, 204))
	if got := read(token, 2, 1); got.Blocks[0].Locked || !strings.Contains(got.Content, secret) {
		t.Fatal("解锁后未返回原始 Markdown")
	}
	blocks[1].Password = ""
	request("PUT", doc, payload(2), writer, 200)
	if read(token, 2, 1).Blocks[0].Locked {
		t.Fatal("无修改保存造成旧凭据失效")
	}

	// 省略 blocks 也要验证作者、版本和正文中仍保留的引用。
	request("PUT", doc, `{"version":1,"title":"旧窗口","content":"旧版本"}`, writer, 409)
	request("PUT", doc, `{"version":2,"title":"测试","content":"公开内容"}`, reader, 409)
	request("PUT", doc, `{"version":2,"title":"测试","content":":::secret{`+privateID+`}"}`, writer, 422)
	read(writer, 2, 3)

	// 跨文档复用 UUID、无效授权均不得覆盖或删除原文档的块。
	request("POST", "documents", `{"title":"另一篇","content":""}`, writer, 201)
	request("PUT", "documents/2", payload(1), writer, 409)
	request("POST", "documents/2/blocks/"+passwordID+"/unlock", `{"password":"block-secret"}`, writer, 404)
	blocks[0].Content = "修改后的私密内容"
	blocks[2].UserIDs = []int64{4}
	request("PUT", doc, payload(2), writer, 422)
	if got := read(writer, 2, 3); strings.Contains(got.Content, blocks[0].Content) {
		t.Fatal("保存失败后部分加密块已被修改")
	}
	blocks[2].UserIDs = []int64{1}
	blocks[1].Password = "changed"
	request("PUT", doc, payload(2), writer, 200)
	read(reader, 3, 1)
	read(admin, 3, 2)
	if !read(token, 3, 1).Blocks[0].Locked {
		t.Fatal("改密后旧的访问凭据依旧有效")
	}
	request("PUT", doc+"/permission", `{"permission":"password","password":"doc-secret"}`, writer, 200)
	request("GET", doc, "", admin, 403)
	request("POST", unlock, `{"password":"changed"}`, nil, 403)
	request("GET", asset, "", nil, 404)
	articleToken := sessionCookie(t, request("POST", doc+"/unlock", `{"password":"doc-secret"}`, nil, 204))
	if !read(articleToken, 3, 1).Blocks[0].Locked {
		t.Fatal("文档密码不应解锁块")
	}
	request("POST", unlock, `{"password":"changed"}`, articleToken, 204)
	// 副本请求仅含作者视图去掉容器后的正文，不能附带原始引用或块正文。
	duplicate := func(text string, status int) {
		t.Helper()
		data, err := json.Marshal(library.DuplicateDocument{Version: 3, Content: text})
		if err != nil {
			t.Fatal(err)
		}
		res := request("POST", doc+"/duplicate", string(data), writer, status)
		var copy library.DuplicateResult
		if status == 201 && (json.Unmarshal(res.Body.Bytes(), &copy) != nil || copy.Document.Content != text || len(copy.Document.Blocks) != 0) {
			t.Fatalf("副本错误：%s", res.Body)
		}
	}
	duplicate(content, 409)
	duplicate(own.Content, 409)
	duplicate("\r\n\r\n公开内容\n\n\n\n", 201)
	request("PUT", doc, `{"title":"测试","content":"公开内容","version":3}`, writer, 200)
	read(writer, 4, 0)
	var remaining int64
	if err := tx.Table("document_block_users").Count(&remaining).Error; err != nil || remaining != 0 {
		t.Fatalf("删除块后授权记录未清理：%d %v", remaining, err)
	}
	// 主文档已无有效引用，清理残留块也要递增版本。重复保存空数组不再增版。
	if err := tx.Exec("INSERT INTO document_blocks (id, document_id) VALUES (?, 1)", privateID).Error; err != nil {
		t.Fatal(err)
	}
	request("PUT", doc, `{"title":"测试","content":"公开内容","version":4}`, writer, 200)
	read(writer, 5, 0)
	request("PUT", doc, `{"title":"测试","content":"公开内容","version":5,"blocks":[]}`, writer, 200)
	read(writer, 5, 0)
}

func TestBookBlockSnapshot(t *testing.T) {
	tx := testSite(t)
	handler, _ := newHandler(tx, testAuth(t, tx), nil)
	request := testRequests(t, &handler)
	owner := loginWithCode(t, request)
	request("POST", "books", `{"path":"guide","title":"手册","cover":"","description":"","position":0}`, owner, 201)
	request("POST", "documents", `{"bookId":1,"title":"章节","content":"普通文字"}`, owner, 201)
	snapshot := func() string {
		req := httptest.NewRequest("GET", "/owner/guide/1", nil)
		req.SetPathValue("username", "owner")
		req.SetPathValue("path", "guide")
		req.SetPathValue("id", "1")
		req.AddCookie(owner)
		res := httptest.NewRecorder()
		parsePage([]byte("<html><head><title>Wiki</title></head><body></body></html>")).documentHandler(tx, false)(res, req)
		if res.Code != 200 {
			t.Fatalf("生成公开手册首屏失败：%d %s", res.Code, res.Body)
		}
		return res.Body.String()
	}
	if !strings.Contains(snapshot(), "initial-document") {
		t.Fatal("普通手册章节应继续返回首屏 JSON")
	}
	const id = "99999999-9999-4999-8999-999999999999"
	request("PUT", "documents/1", `{"title":"章节","version":1,"content":"- 公开列表\n:::secret{`+id+`}\n> 公开引用",
		"blocks":[{"id":"`+id+`","permission":"hidden","content":"私密笔记"}]}`, owner, 200)
	html := snapshot()
	if strings.Contains(html, "initial-document") || strings.Contains(html, id) || strings.Contains(html, "私密笔记") ||
		!strings.Contains(html, "公开列表") || !strings.Contains(html, "公开引用") {
		t.Fatalf("手册章节首屏泄露了块正文或引用，或普通正文缺失：%s", html)
	}
	for _, path := range []string{"documents/1?readonly=true", "articles/1"} {
		body := request("GET", path, "", nil, 200).Body.String()
		if strings.Contains(body, id) || strings.Contains(body, "私密笔记") || strings.Contains(body, `"blocks":`) {
			t.Fatalf("公开阅读泄露私密块：%s", body)
		}
		body = request("GET", path, "", owner, 200).Body.String()
		if !strings.Contains(body, id) || !strings.Contains(body, "私密笔记") {
			t.Fatalf("作者只读查看手册时未返回加密块：%s", body)
		}
	}
	request("PUT", "books/1/permission", `{"permission":"password","password":"book-secret"}`, owner, 200)
	request("GET", "documents/1", "", nil, 403)
	if body := request("GET", "articles/1", "", nil, 200).Body.String(); !strings.Contains(body, `"locked":`) || strings.Contains(body, id) {
		t.Fatalf("未解锁手册仍返回块：%s", body)
	}
}
