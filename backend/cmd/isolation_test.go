package main

import (
	"net/http"
	"strings"
	"testing"

	"gorm.io/gorm"
)

func checkMemberIsolation(t *testing.T, db *gorm.DB, request wikiRequest, admin, member *http.Cookie) {
	t.Helper()
	authors := map[string]string{"1": "owner", "2": "writer"}
	for i, cookie := range []*http.Cookie{admin, member} {
		id := []string{"1", "2"}[i]
		request("POST", "categories", `{"name":"分类`+id+`","description":"","cover":""}`, cookie, 201)
		request("POST", "books", `{"categoryId":`+id+`,"path":"book-`+id+`","title":"私人手册`+id+`","description":"","cover":"","position":0,"visible":false}`, cookie, 201)
		request("POST", "documents/import", `{"bookId":`+id+`,"documents":[{"parentIndex":null,"title":"文章","content":"私有正文"}]}`, cookie, 201)
		request("POST", "sections", `{"bookId":`+id+`,"title":"分组"}`, cookie, 201)
		if !strings.Contains(request("GET", "books/book-"+id+"?username="+authors[id]+"&readonly=true", "", cookie, 200).Body.String(), `"canEdit":true`) {
			t.Fatal("作者不能切换编辑模式")
		}
		request("GET", "documents/"+id, "", cookie, 200)
	}
	// 数据库约束防止在保存手册时指定他人的分类。
	if err := db.SavePoint("foreign_category").Error; err != nil {
		t.Fatal(err)
	}
	request("PUT", "books/2", `{"categoryId":1,"path":"book-2","title":"私人手册2","description":"","cover":"","position":0}`, member, 409)
	if err := db.RollbackTo("foreign_category").Error; err != nil {
		t.Fatal(err)
	}
	request("GET", "admin/cleanup", "", member, 403)
	request("GET", "admin/document-settings", "", member, 200)
	request("PUT", "admin/document-settings", `{"referenceAssets":true}`, member, 403)
	request("PUT", "site-settings", "{}", member, 403)
	const publish = `{"permission":"public"}`
	for i, visitor := range []*http.Cookie{admin, member} {
		id := []string{"2", "1"}[i]
		request("GET", "documents/recent?username="+authors[id]+"&edited=true", "", visitor, 403)
		for _, path := range []string{"library", "library?username=" + authors[id], "documents/recent"} {
			body := request("GET", path, "", visitor, 200).Body.String()
			if strings.Contains(body, "私人手册"+id) || strings.Contains(body, "分类"+id) || strings.Contains(body, "私有正文") {
				t.Fatalf("%s 泄露他人的隐藏内容", path)
			}
		}
		request("GET", "books/book-"+id+"?username="+authors[id], "", visitor, 404)
		request("GET", "documents/"+id, "", visitor, 404)
		request("GET", "articles/"+id, "", visitor, 404)
		request("PUT", "categories/"+id, `{"name":"改名","description":"","cover":""}`, visitor, 404)
		request("PUT", "books/"+id+"/permission", publish, visitor, 404)
		request("PUT", "documents/"+id+"/permission", publish, visitor, 404)
		request("PUT", "documents/"+id+"/visibility", `{"visible":true}`, visitor, 404)
		request("PUT", "documents/"+id+"/slug", `{"slug":"changed","expectedBookId":`+id+`}`, visitor, 404)
		request("PUT", "documents/"+id, `{"title":"改名","content":"覆盖","version":1}`, visitor, 409)
		request("PUT", "sections/"+id, `{"title":"改名"}`, visitor, 404)
		request("POST", "documents/"+id+"/duplicate", `{"content":"私有正文","version":1}`, visitor, 404)
		request("POST", "documents/import", `{"bookId":`+id+`,"documents":[{"parentIndex":null,"title":"文章","content":""}]}`, visitor, 404)
		request("DELETE", "documents/"+id+"?expectedBookId="+id, "", visitor, 404)
		request("DELETE", "books/"+id+"?expectedDocumentCount=1", "", visitor, 404)
		request("DELETE", "categories/"+id, "", visitor, 404)
		request("DELETE", "sections/"+id, "", visitor, 404)
	}
	// 站长访问其他作者的手册，必须遵守与访客相同的密码和隐藏规则。
	request("PUT", "books/2/permission", `{"permission":"password","password":"secret"}`, member, 200)
	request("GET", "documents/2", "", admin, 403)
	unlocked := request("POST", "books/2/unlock", `{"password":"secret"}`, admin, 204).Result().Cookies()
	if len(unlocked) != 1 {
		t.Fatal("未获得解锁凭据")
	}
	request("GET", "documents/2", "", unlocked[0], 403)
	request("GET", "documents/2", "", member, 200)
	if !strings.Contains(request("GET", "articles/2", "", admin, 200).Body.String(), `"locked"`) {
		t.Fatal("站长绕过了独立阅读密码")
	}
	request("PUT", "books/2/permission", publish, member, 200)
	request("GET", "documents/2", "", admin, 200)
	if !strings.Contains(request("GET", "books/book-2?username=writer", "", admin, 200).Body.String(), `"canEdit":false`) {
		t.Fatal("站长获得了他人手册的编辑权限")
	}
	request("PUT", "books/2/permission", `{"permission":"hidden"}`, member, 200)
	checkMemberAssets(t, db, admin, member, request)
}
