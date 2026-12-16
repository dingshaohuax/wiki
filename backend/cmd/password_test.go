package main

import (
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"gorm.io/gorm"
)

type wikiRequest func(string, string, string, *http.Cookie, int) *httptest.ResponseRecorder

func sessionCookie(t *testing.T, res *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	cookies := res.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].HttpOnly || cookies[0].Value == "" {
		t.Fatal("未返回 HttpOnly 会话 Cookie")
	}
	return cookies[0]
}

func requestEmailCode(t *testing.T, request wikiRequest, path string, cookie *http.Cookie) string {
	t.Helper()
	codes := make(loginCodes, 1)
	defer log.SetOutput(log.Writer())
	log.SetOutput(codes)
	body := ""
	if cookie == nil {
		body = `{"email":"` + os.Getenv("USER_EMAIL") + `"}`
	}
	request("POST", path, body, cookie, 204)
	select {
	case code := <-codes:
		return code
	case <-time.After(3 * time.Second):
		t.Fatal("未收到本地验证码")
		return ""
	}
}

func loginWithCode(t *testing.T, request wikiRequest) *http.Cookie {
	t.Helper()
	code := requestEmailCode(t, request, "auth/code", nil)
	return sessionCookie(t, request("POST", "auth/login", `{"email":"`+os.Getenv("USER_EMAIL")+`","code":"`+code+`"}`, nil, 204))
}

func checkPasswordLogin(t *testing.T, db *gorm.DB, request wikiRequest, restart func()) {
	t.Helper()
	const email = "admin@example.com"
	const renamed = "知识库主编"
	const password = "短"
	next := " " + strings.Repeat("a", 129) + " "
	const set = `{"password":"` + password + `"}`
	reset := `{"password":"` + next + `"}`
	login := func(username, secret string, status int) *httptest.ResponseRecorder {
		t.Helper()
		return request("POST", "auth/login/password", `{"username":"`+username+`","password":"`+secret+`"}`, nil, status)
	}
	checkName := func(cookie *http.Cookie, want string) {
		t.Helper()
		body := request("GET", "session", "", cookie, 200).Body.String()
		if !strings.Contains(body, `"username":"`+want+`"`) {
			t.Fatalf("管理员用户名应为 %q，得到 %s", want, body)
		}
	}

	restart()
	if strings.Contains(request("GET", "session", "", nil, 200).Body.String(), `"passwordEnabled":true`) {
		t.Fatal("首次登录应只允许邮箱验证码")
	}
	login("admin", password, 401)
	request("POST", "auth/password/code", "", nil, 401)
	request("PUT", "auth/password", set, nil, 401)
	verified := loginWithCode(t, request)
	checkName(verified, "admin")
	request("PUT", "auth/password", `{"username":"  ","password":"12345"}`, verified, 422)
	request("PUT", "auth/password", `{"username":"admin"}`, verified, 422)
	for _, invalid := range []string{"", "   ", "　"} {
		request("PUT", "auth/password", `{"password":"`+invalid+`"}`, verified, 422)
	}
	current := sessionCookie(t, request("PUT", "auth/password", set, verified, 204))
	request("GET", "admin/cleanup", "", verified, 401)
	request("GET", "admin/cleanup", "", current, 200)

	// 重启后，公开接口只应告诉访客本站是否支持密码登录。
	restart()
	var hash string
	if err := db.Raw("SELECT password_hash FROM users").Scan(&hash).Error; err != nil || hash == "" || strings.Contains(hash, password) {
		t.Fatalf("未保存密码哈希，错误 %v", err)
	}
	for _, path := range []string{"session", "site-settings"} {
		body := request("GET", path, "", nil, 200).Body.String()
		if strings.Contains(body, hash) || strings.Contains(body, password) || strings.Contains(body, email) || strings.Contains(body, `"username"`) {
			t.Fatalf("%s 泄露管理员凭证", path)
		}
		if path == "session" && !strings.Contains(body, `"passwordEnabled":true`) {
			t.Fatal("已设密码时应默认使用密码登录")
		}
	}
	request("POST", "auth/login/password", `{"email":"`+email+`","password":"`+password+`"}`, nil, 422)
	login(email, password, 401)
	signedIn := sessionCookie(t, login("admin", password, 204))
	if !strings.Contains(request("GET", "session", "", signedIn, 200).Body.String(), `"passwordNeedsCode":true`) {
		t.Fatal("密码登录后改密应要求邮箱验证")
	}
	request("PUT", "auth/password", reset, signedIn, 403)

	// 单改用户名需验证邮箱，原密码保持有效，其他设备的会话失效。
	other := sessionCookie(t, login("admin", password, 204))
	request("PUT", "auth/password", `{"username":"`+renamed+`"}`, signedIn, 403)
	code := requestEmailCode(t, request, "auth/password/code?usernameOnly=true", signedIn)
	changeName := `{"username":"  ` + renamed + `  ","code":"` + code + `"}`
	current = sessionCookie(t, request("PUT", "auth/password", changeName, signedIn, 204))
	checkName(current, renamed)
	request("GET", "admin/cleanup", "", other, 401)
	if err := library.Init(db, testSchema); err != nil {
		t.Fatal(err)
	}
	restart()
	if strings.Contains(request("GET", "session", "", nil, 200).Body.String(), renamed) {
		t.Fatal("访客不应看到修改后的用户名")
	}
	login("admin", password, 401)
	signedIn = sessionCookie(t, login(renamed, password, 204))

	// 密码被限流时仍能通过邮箱登录并重设密码，旧会话和旧密码同时失效。
	for range 5 {
		login(renamed, "wrong login password", 401)
	}
	login(renamed, password, 429)
	recovered := loginWithCode(t, request)
	checkName(recovered, renamed)
	sessionCookie(t, request("PUT", "auth/password", reset, recovered, 204))
	request("GET", "admin/cleanup", "", signedIn, 401)
	login(renamed, password, 401)
	login(renamed, strings.TrimSpace(next), 401)
	signedIn = sessionCookie(t, login(renamed, next, 204))
	code = requestEmailCode(t, request, "auth/password/code", signedIn)
	change := `{"username":"editor","password":"` + password + `","code":"` + code + `"}`
	current = sessionCookie(t, request("PUT", "auth/password", change, signedIn, 204))
	request("PUT", "auth/password", change, current, 403)
	login(renamed, password, 401)
	login("editor", password, 204)

	t.Setenv("USER_EMAIL", "other@example.com")
	restart()
	login("editor", password, 401)
	verified = loginWithCode(t, request)
	checkName(verified, "admin")
	request("PUT", "auth/password", `{"username":"new-owner"}`, verified, 204)
	login("new-owner", password, 401)
	if strings.Contains(request("GET", "session", "", nil, 200).Body.String(), `"passwordEnabled":true`) {
		t.Fatal("新管理员只设置用户名时不能继承旧密码")
	}
	request("PUT", "auth/password", reset, loginWithCode(t, request), 204)
	login("new-owner", next, 204)
}
