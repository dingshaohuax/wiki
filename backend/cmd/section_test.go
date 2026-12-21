package main

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
)

func checkSections(t *testing.T, admin *http.Cookie, request wikiRequest) {
	t.Helper()
	decode := func(res *httptest.ResponseRecorder, out any) {
		t.Helper()
		if err := json.Unmarshal(res.Body.Bytes(), out); err != nil {
			t.Fatalf("解析分组响应失败：%v，%s", err, res.Body)
		}
	}
	// 用同一套断言检查移动后的响应与重新读取的目录，组名和顶层文档共用排序。
	check := func(res *httptest.ResponseRecorder, want string) library.Handbook {
		t.Helper()
		var book library.Handbook
		decode(res, &book)
		names := map[int64]string{}
		rows := map[int32]string{}
		for _, s := range book.Sections {
			names[s.ID] = s.Title
			rows[s.Position] = "#" + s.Title
		}
		for _, d := range book.Documents {
			if d.ParentID != nil {
				if d.SectionID != nil {
					t.Fatalf("子文档不应直接关联分组：%+v", d)
				}
				continue
			}
			title := d.Title
			if d.SectionID != nil {
				title = names[*d.SectionID] + "/" + title
			}
			rows[d.Position] = title
		}
		var labels []string
		for _, pos := range slices.Sorted(maps.Keys(rows)) {
			labels = append(labels, rows[pos])
		}
		if got := strings.Join(labels, " "); got != want {
			t.Fatalf("目录应为 %q，得到 %q：%s", want, got, res.Body)
		}
		return book
	}

	var book library.Book
	decode(request("POST", "books", `{"categoryId":1,"path":"sections","title":"Python","cover":"","description":"","position":0}`, admin, 201), &book)
	create := func(title string) library.Section {
		t.Helper()
		var section library.Section
		decode(request("POST", "sections", fmt.Sprintf(`{"bookId":%d,"title":%q}`, book.ID, title), admin, 201), &section)
		if section.ID == 0 || section.BookID != book.ID || section.Title != title {
			t.Fatalf("新建分组有误：%+v", section)
		}
		return section
	}
	request("POST", "sections", `{"bookId":1,"title":"新建"}`, nil, 401)
	request("POST", "sections", `{"bookId":1,"title":"   "}`, admin, 422)
	basic, advanced := create("入门"), create("进阶")
	create("空组")
	basicPath := fmt.Sprintf("sections/%d", basic.ID)
	advancedPath := fmt.Sprintf("sections/%d", advanced.ID)
	request("PUT", basicPath, `{"title":"基础"}`, admin, 200)
	request("DELETE", basicPath, "", nil, 401)

	var first library.Document
	decode(request("POST", "documents", fmt.Sprintf(`{"bookId":%d,"sectionId":%d,"title":"变量","content":"正文"}`, book.ID, basic.ID), admin, 201), &first)
	if first.SectionID == nil || *first.SectionID != basic.ID {
		t.Fatalf("新文档缺少分组：%+v", first)
	}
	request("POST", "documents/import", fmt.Sprintf(`{"bookId":%d,"sectionId":%d,"documents":[
		{"title":"循环","content":"","parentIndex":null},
		{"title":"示例","content":"","parentIndex":0}
	]}`, book.ID, basic.ID), admin, 201)
	request("POST", "documents", fmt.Sprintf(`{"bookId":%d,"sectionId":%d,"parentId":%d,"title":"冲突","content":""}`, book.ID, basic.ID, first.ID), admin, 422)
	request("POST", "documents", fmt.Sprintf(`{"bookId":1,"sectionId":%d,"title":"跨手册","content":""}`, basic.ID), admin, 404)
	firstPath := fmt.Sprintf("documents/%d", first.ID)
	var copyResult library.DuplicateResult
	decode(request("POST", firstPath+"/duplicate", `{"version":1,"content":"正文"}`, admin, 201), &copyResult)
	copyDoc := copyResult.Document
	if copyDoc.SectionID == nil || *copyDoc.SectionID != basic.ID || copyDoc.Visible {
		t.Fatalf("副本没有保留分组或默认为隐藏：%+v", copyDoc)
	}
	check(request("GET", "books/sections?username=owner", "", admin, 200), "#基础 基础/变量 基础/变量（副本） 基础/循环 #进阶 #空组")

	into := fmt.Sprintf(`{"targetType":"section","targetId":%d,"placement":"inside"}`, advanced.ID)
	request("PUT", "documents/1/move", into, admin, 404)
	request("PUT", basicPath+"/move", into, nil, 401)
	request("PUT", basicPath+"/move", into, admin, 409)
	request("PUT", basicPath+"/move", `{"targetId":1,"placement":"before"}`, admin, 404)
	request("PUT", advancedPath+"/move", fmt.Sprintf(`{"targetId":%d,"placement":"after"}`, first.ID), admin, 409)
	check(request("PUT", fmt.Sprintf("documents/%d/move", copyDoc.ID), into, admin, 200), "#基础 基础/变量 基础/循环 #进阶 进阶/变量（副本） #空组")
	// 只读时排除空分组和只有隐藏文档的分组，手册上锁后不泄露任何分组名。
	check(request("GET", "books/sections?username=owner", "", nil, 200), "#基础 基础/变量 基础/循环")
	check(request("GET", "books/sections?username=owner&readonly=true", "", admin, 200), "#基础 基础/变量 基础/循环")
	permission := fmt.Sprintf("books/%d/permission", book.ID)
	request("PUT", permission, `{"permission":"password","password":"book-secret"}`, admin, 200)
	if locked := check(request("GET", "books/sections?username=owner", "", nil, 200), ""); !locked.Locked {
		t.Fatal("手册应处于锁定状态")
	}
	request("PUT", permission, `{"permission":"public"}`, admin, 200)

	beforeBasic := fmt.Sprintf(`{"targetType":"section","targetId":%d,"placement":"before"}`, basic.ID)
	check(request("PUT", advancedPath+"/move", beforeBasic, admin, 200), "#进阶 进阶/变量（副本） #基础 基础/变量 基础/循环 #空组")
	// 放进另一篇文档时清空分组，放到它后面时继承其分组。
	check(request("PUT", firstPath+"/move", fmt.Sprintf(`{"targetId":%d,"placement":"inside"}`, copyDoc.ID), admin, 200),
		"#进阶 进阶/变量（副本） #基础 基础/循环 #空组")
	check(request("PUT", firstPath+"/move", fmt.Sprintf(`{"targetId":%d,"placement":"after"}`, copyDoc.ID), admin, 200),
		"#进阶 进阶/变量（副本） 进阶/变量 #基础 基础/循环 #空组")
	check(request("PUT", firstPath+"/move", beforeBasic, admin, 200), "#进阶 进阶/变量（副本） 变量 #基础 基础/循环 #空组")
	before := check(request("GET", "books/sections?username=owner", "", admin, 200), "#进阶 进阶/变量（副本） 变量 #基础 基础/循环 #空组")
	if len(before.Documents) != 4 || before.Documents[3].ParentID == nil || *before.Documents[3].ParentID != before.Documents[2].ID {
		t.Fatalf("导入的子树未保留：%+v", before.Documents)
	}
	request("DELETE", basicPath, "", admin, 204)
	after := check(request("GET", "books/sections?username=owner", "", admin, 200), "#进阶 进阶/变量（副本） 变量 循环 #空组")
	before.Documents[2].SectionID = nil
	if !reflect.DeepEqual(before.Documents, after.Documents) {
		t.Fatalf("解散分组应仅清空分组引用，得到 %+v", after.Documents)
	}
}
