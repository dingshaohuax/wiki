package main

import (
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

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

func requestEmailCode(t *testing.T, request wikiRequest, cookie *http.Cookie) string {
	t.Helper()
	codes := make(loginCodes, 1)
	defer log.SetOutput(log.Writer())
	log.SetOutput(codes)
	if cookie == nil {
		request("POST", "auth/code", `{"email":"`+os.Getenv("USER_EMAIL")+`"}`, nil, 204)
	} else {
		request("POST", "auth/password/code", "", cookie, 204)
	}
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
	code := requestEmailCode(t, request, nil)
	return sessionCookie(t, request("POST", "auth/login", `{"email":"`+os.Getenv("USER_EMAIL")+`","code":"`+code+`"}`, nil, 204))
}

func checkPasswordLogin(t *testing.T, db *gorm.DB, request wikiRequest, restart func()) {
	t.Helper()
	const email = "admin@example.com"
	const password = "first login password"
	const next = "second login password"
	const set = `{"password":"` + password + `"}`
	const reset = `{"password":"` + next + `"}`
	login := func(address, secret string, status int) *httptest.ResponseRecorder {
		t.Helper()
		return request("POST", "auth/login/password", `{"email":"`+address+`","password":"`+secret+`"}`, nil, status)
	}

	restart()
	if strings.Contains(request("GET", "session", "", nil, 200).Body.String(), `"passwordEnabled":true`) {
		t.Fatal("首次登录应只允许邮箱验证码")
	}
	login(email, password, 401)
	request("POST", "auth/password/code", "", nil, 401)
	request("PUT", "auth/password", set, nil, 401)
	verified := loginWithCode(t, request)
	for _, invalid := range []string{strings.Repeat("字", 14), strings.Repeat("a", 129)} {
		request("PUT", "auth/password", `{"password":"`+invalid+`"}`, verified, 422)
	}
	current := sessionCookie(t, request("PUT", "auth/password", set, verified, 204))
	request("GET", "admin/cleanup", "", verified, 401)
	request("GET", "admin/cleanup", "", current, 200)

	// 重启后，公开接口只应告诉访客本站是否支持密码登录。
	restart()
	var hash string
	if err := db.Raw("SELECT password_hash FROM wiki_admin_auth").Scan(&hash).Error; err != nil || hash == "" || strings.Contains(hash, password) {
		t.Fatalf("未保存密码哈希，错误 %v", err)
	}
	for _, path := range []string{"session", "site-settings"} {
		body := request("GET", path, "", nil, 200).Body.String()
		if strings.Contains(body, hash) || strings.Contains(body, password) || strings.Contains(body, email) {
			t.Fatalf("%s 泄露管理员凭证", path)
		}
		if path == "session" && !strings.Contains(body, `"passwordEnabled":true`) {
			t.Fatal("已设密码时应默认使用密码登录")
		}
	}
	login("other@example.com", password, 401)
	signedIn := sessionCookie(t, login(email, password, 204))
	if !strings.Contains(request("GET", "session", "", signedIn, 200).Body.String(), `"passwordNeedsCode":true`) {
		t.Fatal("密码登录后改密应要求邮箱验证")
	}
	request("PUT", "auth/password", reset, signedIn, 403)

	// 密码被限流时仍能通过邮箱登录并重设密码，旧会话和旧密码同时失效。
	for range 5 {
		login(email, "wrong login password", 401)
	}
	login(email, password, 429)
	recovered := loginWithCode(t, request)
	sessionCookie(t, request("PUT", "auth/password", reset, recovered, 204))
	request("GET", "admin/cleanup", "", signedIn, 401)
	login(email, password, 401)
	signedIn = sessionCookie(t, login(email, next, 204))
	code := requestEmailCode(t, request, signedIn)
	change := `{"password":"` + password + `","code":"` + code + `"}`
	current = sessionCookie(t, request("PUT", "auth/password", change, signedIn, 204))
	request("PUT", "auth/password", change, current, 403)

	t.Setenv("USER_EMAIL", "other@example.com")
	restart()
	login("other@example.com", password, 401)
	if strings.Contains(request("GET", "session", "", nil, 200).Body.String(), `"passwordEnabled":true`) {
		t.Fatal("更换管理员后应先验证新邮箱")
	}
	request("PUT", "auth/password", reset, loginWithCode(t, request), 204)
	login("other@example.com", next, 204)
}
