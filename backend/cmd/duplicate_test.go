package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
)

func checkDuplicateDocument(t *testing.T, cookie *http.Cookie,
	request func(string, string, string, *http.Cookie, int) *httptest.ResponseRecorder,
	checkHTML func(int64, string)) {
	t.Helper()
	res := request("POST", "books", `{"categoryId":1,"path":"duplicate","title":"副本测试","cover":"","description":"","position":0,"visible":true}`, cookie, 201)
	var book library.Book
	if err := json.Unmarshal(res.Body.Bytes(), &book); err != nil {
		t.Fatal(err)
	}
	res = request("POST", "documents/import", fmt.Sprintf(`{"bookId":%d,"documents":[
		{"parentIndex":null,"title":"根目录","content":""},
		{"parentIndex":0,"title":"原文","content":""},
		{"parentIndex":1,"title":"子文档","content":""},
		{"parentIndex":0,"title":"下一篇","content":""}
	]}`, book.ID), cookie, 201)
	var list library.DocumentList
	if json.Unmarshal(res.Body.Bytes(), &list) != nil || len(list.Documents) != 4 {
		t.Fatalf("创建测试文档失败：%s", res.Body)
	}
	root, source, child, next := list.Documents[0], list.Documents[1], list.Documents[2], list.Documents[3]
	path := fmt.Sprintf("documents/%d", source.ID)
	request("PUT", path, `{"title":"`+strings.Repeat("长", 180)+`","content":"**修订**","version":1}`, cookie, 200)
	request("PUT", path+"/slug", fmt.Sprintf(`{"slug":"original","expectedBookId":%d}`, book.ID), cookie, 200)
	request("PUT", path+"/permission", `{"permission":"password","password":"chapter-secret"}`, cookie, 200)
	before := request("GET", "books/duplicate?username=owner", "", cookie, 200).Body.String()
	const body = `{"version":2,"content":"**修订**"}`
	request("POST", path+"/duplicate", body, nil, 401)
	request("POST", "documents/999999/duplicate", body, cookie, 404)
	request("POST", path+"/duplicate", `{"content":"**修订**"}`, cookie, 422)
	request("POST", path+"/duplicate", `{"version":1,"content":"**修订**"}`, cookie, 409)
	request("POST", path+"/duplicate", `{"version":2,"content":"其它内容"}`, cookie, 409)
	if request("GET", "books/duplicate?username=owner", "", cookie, 200).Body.String() != before {
		t.Fatal("创建副本失败后目录发生变化")
	}

	res = request("POST", path+"/duplicate", body, cookie, 201)
	var result library.DuplicateResult
	if json.Unmarshal(res.Body.Bytes(), &result) != nil || len(result.Documents) != 5 {
		t.Fatalf("应只新增一篇并返回整本目录：%s", res.Body)
	}
	doc, docs := result.Document, result.Documents
	if doc.ID == source.ID || doc.BookID != book.ID || doc.ParentID == nil || *doc.ParentID != root.ID ||
		doc.Position != 2 || doc.Title != strings.Repeat("长", 176)+"（副本）" || doc.Content != "**修订**" ||
		doc.Visible || doc.PasswordProtected || doc.Slug != nil || doc.Version != 1 {
		t.Fatalf("副本的内容、位置或权限有误：%+v", doc)
	}
	if docs[0].ID != root.ID || docs[1].ID != source.ID || docs[2].ID != doc.ID ||
		docs[3].ID != next.ID || docs[3].Position != 3 || docs[4].ID != child.ID ||
		docs[4].ParentID == nil || *docs[4].ParentID != source.ID ||
		!docs[1].PasswordProtected || docs[1].Slug == nil || *docs[1].Slug != "original" || docs[1].Version != 2 {
		t.Fatalf("原文、子文档或同级顺序有误：%+v", docs)
	}
	checkHTML(doc.ID, "<strong>修订</strong>")
	duplicate := fmt.Sprintf("documents/%d", doc.ID)
	request("GET", duplicate, "", nil, 404)
	request("DELETE", fmt.Sprintf("%s?expectedBookId=%d&cascade=true", path, book.ID), "", cookie, 204)
	request("PUT", duplicate+"/permission", `{"permission":"public"}`, cookie, 200)
	if !strings.Contains(request("GET", duplicate, "", nil, 200).Body.String(), "**修订**") {
		t.Fatal("删除原文后副本应保留原正文")
	}

	res = request("POST", fmt.Sprintf("documents/%d/duplicate", root.ID), `{"version":1,"content":""}`, cookie, 201)
	var empty library.DuplicateResult
	if json.Unmarshal(res.Body.Bytes(), &empty) != nil || empty.Document.ParentID != nil ||
		empty.Document.Position != 2 || empty.Document.Title != "根目录（副本）" || empty.Document.Visible {
		t.Fatalf("根目录空文档的副本有误：%s", res.Body)
	}
}
