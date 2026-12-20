package main

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"github.com/dingshaohuax/wiki/backend/internal/platform/database"
)

func TestPublicArtalkConfig(t *testing.T) {
	for _, key := range []string{"USER_EMAIL", "ARTALK_ADMIN_NAME", "ARTALK_ADMIN_EMAIL", "ARTALK_ADMIN_PASSWORD"} {
		t.Setenv(key, "")
	}
	for _, tc := range []struct{ name, server, site, want string }{
		{"disabled", "", "Custom", ""},
		{"default", "https://comments.example.com", "", "Wiki"},
		{"blank", "https://comments.example.com", "  ", "Wiki"},
		{"custom", "https://comments.example.com", "  技术笔记 Comments  ", "技术笔记 Comments"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("ARTALK_SERVER", tc.server)
			t.Setenv("ARTALK_SITE", tc.site)
			handler, _ := newHandler(nil, testAuth(t, nil), testComments(t))
			res := httptest.NewRecorder()
			handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/session", nil))
			var session struct {
				ArtalkServer string
				ArtalkSite   string
				CommentAdmin bool
			}
			if err := json.Unmarshal(res.Body.Bytes(), &session); err != nil {
				t.Fatal(err)
			}
			if res.Code != http.StatusOK || session.ArtalkServer != tc.server || session.ArtalkSite != tc.want || session.CommentAdmin {
				t.Fatalf("评论配置错误：%s", res.Body.String())
			}
		})
	}
}

func TestCommentAdmin(t *testing.T) {
	var logins, edits, deletes atomic.Int32
	artalk := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == "POST" && r.URL.Path == "/api/v2/user/access_token" {
			logins.Add(1)
			var user struct{ Name, Email, Password string }
			if json.NewDecoder(r.Body).Decode(&user) != nil || user.Name != "moderator" ||
				user.Email != "moderator@example.com" || user.Password != "test-password" {
				t.Error("评论管理员登录信息不匹配")
			}
			if logins.Load() == 1 {
				io.WriteString(w, `{"token":"test-token","user":{"is_admin":true}}`)
			} else {
				io.WriteString(w, `{"token":"renewed","user":{"is_admin":true}}`)
			}
			return
		}
		token := r.Header.Get("Authorization")
		if r.Method == "DELETE" && token == "Bearer test-token" {
			http.Error(w, `{"need_login":true}`, http.StatusForbidden)
			return
		}
		if token != "Bearer test-token" && token != "Bearer renewed" {
			t.Error("缺少评论管理员令牌")
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v2/comments/7":
			io.WriteString(w, `{"comment":{"id":7,"site_name":"Team Notes","page_key":"/guestbook","content":"**原文**",
				"rid":3,"is_pinned":true,"is_pending":true,"is_collapsed":false,"nick":"访客","email_encrypted":"hash"}}`)
		case "GET /api/v2/comments/8":
			io.WriteString(w, `{"comment":{"id":8,"site_name":"Wiki","page_key":"/guestbook"}}`)
		case "GET /api/v2/comments/9":
			io.WriteString(w, `{"comment":{"id":9,"site_name":"Team Notes","page_key":"/doc/1"}}`)
		case "GET /api/v2/comments/10", "GET /api/v2/comments/11":
			io.WriteString(w, `{"comment":{"id":10,"site_name":"Team Notes","page_key":"/guestbook/owner","content":"**原文**"}}`)
		case "GET /api/v2/comments/12":
			io.WriteString(w, `{"comment":{"id":12,"site_name":"Wiki","page_key":"/guestbook/owner"}}`)
		case "PUT /api/v2/comments/10":
			edits.Add(1)
			var body map[string]any
			if json.NewDecoder(r.Body).Decode(&body) != nil || body["page_key"] != "/guestbook/owner" || body["content"] != "**修订**" {
				t.Errorf("个人留言更新内容或归属有误：%v", body)
			}
			io.WriteString(w, `{"id":10,"content":"**修订**"}`)
		case "PUT /api/v2/comments/7":
			edits.Add(1)
			var body map[string]any
			if json.NewDecoder(r.Body).Decode(&body) != nil || body["content"] != "**修订**" ||
				body["site_name"] != "Team Notes" || body["page_key"] != "/guestbook" || body["rid"] != 3.0 ||
				body["nick"] != nil || body["email"] != nil || body["email_encrypted"] != nil ||
				body["is_pinned"] != true || body["is_pending"] != true || body["is_collapsed"] != false {
				t.Errorf("评论更新内容或状态有误：%v", body)
			}
			io.WriteString(w, `{"id":7,"content":"**修订**"}`)
		case "DELETE /api/v2/comments/7", "DELETE /api/v2/comments/10":
			deletes.Add(1)
			io.WriteString(w, `{"msg":"Success"}`)
		default:
			t.Errorf("意外的评论服务请求 %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer artalk.Close()
	t.Setenv("ARTALK_SERVER", artalk.URL)
	t.Setenv("ARTALK_SITE", " Team Notes ")
	t.Setenv("ARTALK_ADMIN_NAME", "moderator")
	t.Setenv("ARTALK_ADMIN_EMAIL", "moderator@example.com")
	t.Setenv("ARTALK_ADMIN_PASSWORD", "test-password")
	t.Setenv("USER_EMAIL", "admin@example.com")
	t.Setenv("USER_USERNAME", "owner")
	t.Setenv("AUTH_LOG_CODE", "true")
	t.Setenv("REDIS_ADDR", "")
	handler, _ := newHandler(nil, testAuth(t, nil), testComments(t))
	var cookie *http.Cookie
	request := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if cookie != nil {
			req.AddCookie(cookie)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, res.Code, status, res.Body)
		}
		return res
	}
	const path = "comments/7?pageKey=%2Fguestbook"
	const edit = `{"content":"**修订**","original":"**原文**"}`
	if strings.Contains(request("GET", "session", "", 200).Body.String(), `"commentAdmin":true`) {
		t.Fatal("访客不应有评论管理权限")
	}
	request("PUT", path, edit, 401)
	request("DELETE", path, "", 401)
	codes := make(loginCodes, 1)
	defer log.SetOutput(log.Writer())
	log.SetOutput(codes)
	request("POST", "auth/code", `{"email":"admin@example.com"}`, 204)
	select {
	case code := <-codes:
		res := request("POST", "auth/login", `{"email":"admin@example.com","code":"`+code+`"}`, 204)
		cookie = res.Result().Cookies()[0]
	case <-time.After(3 * time.Second):
		t.Fatal("未收到本地验证码")
	}
	request("DELETE", "comments/8?pageKey=%2Fguestbook", "", 404)
	request("PUT", "comments/9?pageKey=%2Fguestbook", edit, 404)
	request("DELETE", "comments/7?pageKey=%2Fother", "", 422)
	request("PUT", "comments/7", edit, 422)
	request("PUT", path, `{"content":"修订","original":"旧稿"}`, 409)
	request("PUT", path, `{"content":" ","original":"**原文**"}`, 422)
	request("PUT", path, edit, 204)
	if logins.Load() != 1 {
		t.Fatal("应复用评论管理令牌")
	}
	request("DELETE", path, "", 204)
	session := request("GET", "session", "", 200).Body.String()
	if !strings.Contains(session, `"artalkSite":"Team Notes"`) || !strings.Contains(session, `"commentAdmin":true`) || strings.Contains(session, "moderator") ||
		strings.Contains(session, "test-password") || strings.Contains(session, "test-token") {
		t.Fatal("会话缺少评论管理权限或泄露了评论管理员凭证")
	}
	request("POST", "auth/logout", "", 204)
	request("DELETE", path, "", 401)
	if logins.Load() != 2 || edits.Load() != 1 || deletes.Load() != 1 {
		t.Fatalf("应只续期一次，编辑和删除各一次，实际登录、编辑和删除次数为 %d、%d、%d", logins.Load(), edits.Load(), deletes.Load())
	}
	t.Run("PersonalGuestbook", func(t *testing.T) {
		edits.Store(0)
		deletes.Store(0)
		checkPersonalGuestbook(t)
		if edits.Load() != 1 || deletes.Load() != 1 {
			t.Fatalf("个人留言应只编辑和删除各一次，实际为 %d、%d", edits.Load(), deletes.Load())
		}
	})
}

func checkPersonalGuestbook(t *testing.T) {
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
	a := testAuth(t, tx)
	if err := tx.Exec("INSERT INTO users (email, username) VALUES ('writer@example.com', 'writer')").Error; err != nil {
		t.Fatal(err)
	}
	handler, _ := newHandler(tx, a, testComments(t))
	request := testRequests(t, &handler)
	admin := loginWithCode(t, request)
	t.Setenv("USER_EMAIL", "writer@example.com")
	writer := loginWithCode(t, request)

	// 模拟从旧版升级，站长改名后成员复用原用户名，两人的留言板仍独立。
	if err := tx.Exec("ALTER TABLE users DROP COLUMN legacy_guestbook").Error; err != nil {
		t.Fatal(err)
	}
	if err := library.Init(tx, testSchema); err != nil {
		t.Fatal(err)
	}
	request("PUT", "profile", `{"username":"renamed","nickname":"站长","bio":"","avatar":"","banner":""}`, admin, 200)
	request("PUT", "profile", `{"username":"owner","nickname":"成员","bio":"","avatar":"","banner":""}`, writer, 200)
	if err := library.Init(tx, testSchema); err != nil {
		t.Fatal(err)
	}
	for name, key := range map[string]string{"renamed": "owner", "owner": "writer"} {
		if p, err := library.LoadProfile(tx, name); err != nil || p.GuestbookKey != key {
			t.Fatalf("留言板归属错误: %+v %v", p, err)
		}
	}
	const owner = "comments/10?pageKey=%2Fguestbook%2Fowner"
	const other = "comments/10?pageKey=%2Fguestbook%2Fwriter"
	request("DELETE", owner, "", nil, 401)
	request("DELETE", other, "", writer, 403)
	request("DELETE", "comments/13?pageKey=%2Fguestbook%2Fowner%2Fextra", "", admin, 422)
	request("DELETE", "comments/13?pageKey=%2Fguestbook%2Funknown", "", admin, 404)
	request("DELETE", "comments/11?pageKey=%2Fguestbook%2Fowner", "", admin, 404)
	request("DELETE", "comments/12?pageKey=%2Fguestbook%2Fowner", "", admin, 404)
	request("DELETE", "comments/7?pageKey=%2Fguestbook%2Fowner", "", admin, 404)
	request("DELETE", "comments/10?pageKey=%2Fguestbook", "", admin, 404)
	request("DELETE", other, "", admin, 404)
	request("PUT", owner, `{"content":"**修订**","original":"**原文**"}`, admin, 204)
	request("DELETE", owner, "", admin, 204)
}
