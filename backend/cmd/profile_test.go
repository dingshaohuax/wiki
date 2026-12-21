package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"github.com/dingshaohuax/wiki/backend/internal/library"
	"gorm.io/gorm"
)

func TestProfileUsernames(t *testing.T) {
	for _, username := range []string{"ab", "member-2", "dingshaohua", strings.Repeat("a", 32)} {
		if !auth.ValidUsername(username) {
			t.Errorf("不应拒绝用户名 %q", username)
		}
	}
	for _, username := range []string{"", "admin", "api", "artalk", "book", "recent", "src", "a", "A1", "a-", "ab/c", strings.Repeat("a", 33)} {
		if auth.ValidUsername(username) {
			t.Errorf("不应接受用户名 %q", username)
		}
	}
}

func checkProfileBooks(t *testing.T, request wikiRequest, admin, member *http.Cookie) {
	t.Helper()
	request("GET", "library?username=unknown", "", nil, 404)
	const profile = `{"nickname":"同名","bio":"","avatar":"","banner":"","themeColor":"blue"}`
	request("PUT", "profile", profile, admin, 200)
	request("PUT", "profile", profile, member, 200)
	session := request("GET", "session", "", member, 200).Body.String()
	if !strings.Contains(session, `"username":"writer"`) || !strings.Contains(session, `"nickname":"同名"`) {
		t.Fatal("登录会话缺少用户名或昵称")
	}

	const guide = `{"categoryId":1,"path":"guide","title":"甲的指南","description":"","cover":"","position":0}`
	request("POST", "books", guide, admin, 201)
	request("PUT", "books/2", `{"categoryId":2,"path":"guide","title":"乙的指南","description":"","cover":"","position":0}`, member, 200)
	request("POST", "books", `{"categoryId":2,"path":"hidden","title":"保密","description":"","cover":"","position":1,"visible":false}`, member, 201)
	request("GET", "books/guide", "", nil, 422)
	request("GET", "books/hidden?username=writer", "", admin, 404)
	for path, want := range map[string]string{
		"guide?username=owner": "owner", "guide?username=writer": "writer",
	} {
		var page library.Handbook
		res := request("GET", "books/"+path, "", admin, 200)
		if json.Unmarshal(res.Body.Bytes(), &page) != nil || page.Book.Username != want || page.CanEdit != (want == "owner") ||
			(want == "writer" && (page.Book.ID != 2 || page.Book.Path != "guide")) {
			t.Fatalf("手册地址 %s 指向错误：%s", path, res.Body)
		}
	}
	for _, viewer := range []*http.Cookie{nil, admin, member} {
		raw := request("GET", "library?username=writer", "", viewer, 200).Body.String()
		if !strings.Contains(raw, "乙的指南") || strings.Contains(raw, "甲的指南") || !strings.Contains(raw, "同名") ||
			strings.Contains(raw, "member@example.com") || strings.Contains(raw, "保密") != (viewer == member) {
			t.Fatalf("个人主页内容范围有误：%s", raw)
		}
	}
	if strings.Contains(request("GET", "library", "", member, 200).Body.String(), "保密") {
		t.Fatal("公开目录包含隐藏手册")
	}
	for _, username := range []string{"owner", "writer"} {
		raw := request("GET", "documents/recent?username="+username, "", nil, 200).Body.String()
		if strings.Contains(raw, `"username":"writer"`) != (username == "writer") {
			t.Fatalf("「最近」列表未按作者筛选：%s", raw)
		}
	}
	if location := request("GET", "/doc/2", "", nil, 302).Header().Get("Location"); location != "/writer/guide/2" {
		t.Fatalf("文档永久链接未跳转到作者当前章节地址：%s", location)
	}
}

func checkProfile(t *testing.T, db *gorm.DB, admin, member *http.Cookie, request wikiRequest) {
	t.Helper()
	if err := db.SavePoint("profile").Error; err != nil {
		t.Fatal(err)
	}
	request("GET", "profile", "", nil, 401)
	request("PUT", "profile", "{}", nil, 401)
	if raw := request("GET", "profile", "", member, 200).Body.String(); !strings.Contains(raw, `"nickname":"writer"`) ||
		!strings.Contains(raw, `"username":"writer"`) || !strings.Contains(raw, `"themeColor":"blue"`) || strings.Contains(raw, "member@example.com") {
		t.Fatalf("默认昵称应使用公开用户名且不显示邮箱：%s", raw)
	}
	const payload = `{"nickname":"成员","bio":"介绍","avatar":"","banner":"","themeColor":"blue"}`
	rename := func(name string, status int) {
		request("PUT", "profile", strings.Replace(payload, "{", `{"username":"`+name+`",`, 1), member, status)
	}
	request("GET", "profile/username?username=writer", "", member, 204)
	request("GET", "profile/username?username=owner", "", member, 409)
	request("GET", "profile/username?username=other", "", member, 204)
	rename("owner", 409)
	rename("admin", 422)
	rename("new-name", 422)
	rename("", 422)
	if err := db.Exec("INSERT INTO registration_requests VALUES ('pending@example.com','other','','pending',now()+interval '1 hour')").Error; err != nil {
		t.Fatal(err)
	}
	rename("other", 409)
	if err := db.Exec("UPDATE registration_requests SET expires_at = now() WHERE username='other'").Error; err != nil {
		t.Fatal(err)
	}
	rename("other", 200)
	if p, err := library.LoadProfile(db, "other"); err != nil || p.ID != 2 {
		t.Fatalf("改名后归属错误：%+v %v", p, err)
	}
	if !strings.Contains(request("GET", "session", "", member, 200).Body.String(), `"username":"other"`) {
		t.Fatal("会话未更新")
	}
	request("GET", "library?username=writer", "", nil, 404)
	rename("writer", 200)
	request("PUT", "profile", strings.Replace(payload, "{", `{"id":1,`, 1), member, 422)
	request("PUT", "profile", strings.Replace(payload, "成员", "  ", 1), member, 422)

	const name = assetHash + "_20000101-000000_banner.png"
	const banner = "/api/assets/profile-banner/2-TEST." + name
	store := &cleanupStore{assetStore: assetStore{"users/2/assets/" + name: "banner"}}
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()
	http.DefaultTransport = store
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	if err != nil {
		t.Fatal(err)
	}
	var upload struct{ URL string }
	res := request("POST", "assets/profile-avatar?filename=face.png", string(png), member, 201)
	if json.Unmarshal(res.Body.Bytes(), &upload) != nil || !strings.HasPrefix(upload.URL, "/api/assets/profile-avatar/2-") {
		t.Fatalf("头像地址错误：%s", res.Body)
	}
	request("GET", upload.URL, "", member, 302)
	request("GET", upload.URL, "", admin, 404)
	draft := library.ProfileDraft{Nickname: "成员", Avatar: upload.URL, Banner: banner, ThemeColor: "green"}
	data, _ := json.Marshal(draft)
	request("PUT", "profile", strings.Replace(string(data), `"green"`, `"invalid"`, 1), member, 422)
	request("PUT", "profile", string(data), admin, 422)
	request("PUT", "profile", string(data), member, 200)
	if raw := request("GET", "library?username=writer", "", nil, 200).Body.String(); !strings.Contains(raw, `"themeColor":"green"`) {
		t.Fatal("访客未收到主页配色")
	}
	if p, err := library.LoadProfile(db, "writer"); err != nil || p.ID != 2 || p.ProfileDraft != draft {
		t.Fatalf("主页资料错误：%+v %v", p, err)
	}
	request("GET", upload.URL, "", nil, 302)
	request("GET", banner, "", nil, 302)
	if raw := request("POST", "admin/cleanup/scan", "", admin, 200).Body.String(); !strings.Contains(raw, `"candidates":[]`) {
		t.Fatalf("清理必须保留主页引用的旧图片：%s", raw)
	}
	request("PUT", "profile", payload, member, 200)
	if p, err := library.LoadProfile(db, "writer"); err != nil || p.ThemeColor != "blue" {
		t.Fatalf("主页配色未恢复为蓝色：%+v %v", p, err)
	}
	request("GET", upload.URL, "", admin, 404)
	request("GET", banner, "", nil, 404)
	request("PUT", "profile", payload, admin, 200)
	if err := db.RollbackTo("profile").Error; err != nil {
		t.Fatal(err)
	}
}
