package main

import (
	"log"
	"net/http"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"github.com/dingshaohuax/wiki/backend/internal/library"
	"github.com/dingshaohuax/wiki/backend/internal/platform/database"
)

type registrationMail chan string

func (m registrationMail) Write(p []byte) (int, error) {
	if strings.Contains(string(p), "（收件人 ") {
		m <- string(p)
	}
	return len(p), nil
}

func TestRegistration(t *testing.T) {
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
	for _, key := range []string{"REDIS_ADDR", "REDIS_PASSWORD", "REDIS_DB"} {
		t.Setenv(key, os.Getenv("TEST_"+key))
	}
	t.Setenv("WIKI_PUBLIC_URL", "https://wiki.example.com/")
	registration := func(allow, approve bool) {
		t.Helper()
		if err := tx.Exec("UPDATE site_settings SET allow_registration = ?, require_approval = ?", allow, approve).Error; err != nil {
			t.Fatal(err)
		}
	}
	registration(true, true)
	t.Setenv("DOGECLOUD_ACCESS_KEY", "access")
	t.Setenv("DOGECLOUD_SECRET_KEY", "secret")
	t.Setenv("DOGECLOUD_BUCKET", "wiki")
	t.Setenv("DOGECLOUD_PUBLIC_URL", "https://cdn.example.com")
	t.Setenv("DOGECLOUD_CDN_AUTH_KEY", "DogeCloudCDNTestDogeCloudCDNTest")
	oldTransport := http.DefaultTransport
	defer func() { http.DefaultTransport = oldTransport }()
	http.DefaultTransport = assetStore{}
	a, err := auth.New(tx)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	handler, _ := newHandler(tx, a)
	request := testRequests(t, &handler)
	mail := make(registrationMail, 8)
	defer log.SetOutput(log.Writer())
	log.SetOutput(mail)
	receive := func(to, pattern string) string {
		t.Helper()
		select {
		case raw := <-mail:
			match := regexp.MustCompile(pattern).FindStringSubmatch(raw)
			if len(match) == 0 || !strings.Contains(raw, "（收件人 "+to+"）") {
				t.Fatalf("未收到发给 %s 的预期邮件 %s", to, pattern)
			}
			return match[len(match)-1]
		case <-time.After(3 * time.Second):
			t.Fatalf("未收到发给 %s 的邮件", to)
			return ""
		}
	}
	admin := loginWithCode(t, request)
	const email = "member@example.com"
	const other = "other@example.com"
	const address = `{"email":"Member@example.com"}`
	application := func(email, username string, reason bool) string {
		t.Helper()
		request("POST", "auth/apply/code", `{"email":"`+email+`"}`, nil, 204)
		code := receive(email, "本地申请验证码 ([0-9]{6})")
		input := `{"email":"` + email + `","code":"` + code + `"`
		request("POST", "auth/login", input+"}", nil, 401)
		if reason {
			input += `,"reason":"写笔记"`
		}
		return input + `,"username":"` + username + `"}`
	}
	apply := func(email, username string) string {
		t.Helper()
		res := request("POST", "auth/apply", application(email, username, true), nil, 200)
		if !strings.Contains(res.Body.String(), `"pending":true`) || res.Header().Get("Set-Cookie") != "" {
			t.Fatalf("待审申请不应登录 %s", res.Body)
		}
		return receive("admin@example.com", `(?s)`+username+`.*https://wiki\.example\.com/review#([a-zA-Z0-9]+)`)
	}
	request("POST", "auth/apply", `{"email":"member@example.com","code":"123456","reason":"写笔记","username":"admin"}`, nil, 422)
	request("POST", "auth/apply", `{"email":"member@example.com","code":"123456","username":"writer"}`, nil, 422)
	token := apply(email, "writer")
	request("POST", "auth/apply", application(email, "other", true), nil, 409)
	request("POST", "auth/apply", application(other, "writer", true), nil, 409)
	preview := request("POST", "auth/review", `{"token":"`+token+`"}`, nil, 200).Body.String()
	if !strings.Contains(preview, email) || !strings.Contains(preview, "写笔记") || !strings.Contains(preview, `"username":"writer"`) {
		t.Fatalf("审核预览缺少申请信息 %s", preview)
	}
	reject := `{"token":"` + token + `","approve":false}`
	request("POST", "auth/review", reject, nil, 200)
	receive(email, "未通过")
	request("POST", "auth/review", reject, nil, 410)
	token = apply(email, "writer")
	if err := tx.Exec("UPDATE registration_requests SET expires_at = now()").Error; err != nil {
		t.Fatal(err)
	}
	request("POST", "auth/review", `{"token":"`+token+`","approve":true}`, nil, 410)
	approve := `{"token":"` + apply(email, "writer") + `","approve":true}`
	request("POST", "auth/review", approve, nil, 200)
	receive(email, "已通过")
	request("POST", "auth/review", approve, nil, 410)
	request("POST", "auth/apply", application(email, "other", true), nil, 409)
	request("POST", "auth/apply", application(other, "writer", true), nil, 409)

	request("POST", "auth/code", address, nil, 204)
	code := receive(email, "本地登录验证码 ([0-9]{6})")
	member := sessionCookie(t, request("POST", "auth/login", `{"email":"`+email+`","code":"`+code+`"}`, nil, 204))
	state := request("GET", "session", "", member, 200).Body.String()
	if !strings.Contains(state, `"userId":2`) || !strings.Contains(state, `"username":"writer"`) || !strings.Contains(state, `"admin":false`) || !strings.Contains(state, `"allowRegistration":true`) {
		t.Fatalf("成员身份错误 %s", state)
	}
	request("GET", "admin/users", "", nil, 401)
	request("GET", "admin/users", "", member, 403)
	request("PUT", "admin/users/2", `{"disabled":true}`, member, 403)
	request("PUT", "admin/users/1", `{"disabled":true}`, admin, 403)
	request("PUT", "auth/password", `{"username":"other","password":"example"}`, member, 422)
	creds := `{"username":"writer","password":"example"}`
	request("PUT", "auth/password", `{"password":"example"}`, member, 204)
	member = sessionCookie(t, request("POST", "auth/login/password", creds, nil, 204))
	users := request("GET", "admin/users", "", admin, 200).Body.String()
	if !strings.Contains(users, email) || !strings.Contains(users, "writer") || strings.Contains(users, "password") {
		t.Fatalf("用户列表错误 %s", users)
	}

	checkMemberIsolation(t, tx, request, admin, member)
	checkProfile(t, tx, admin, member, request)
	checkProfileBooks(t, request, admin, member)
	request("PUT", "admin/users/2", `{"disabled":true}`, admin, 204)
	request("POST", "auth/login/password", creds, nil, 401)
	request("PUT", "admin/users/2", `{"disabled":false}`, admin, 204)
	if !strings.Contains(request("GET", "session", "", member, 200).Body.String(), `"userId":0`) {
		t.Fatal("重新启用后旧会话不应恢复")
	}
	// 切换为免审模式后，已有申请仍占用用户名和邮箱。
	token = apply(other, "pending-user")
	registration(true, false)
	const direct = "direct@example.com"
	request("POST", "auth/apply", `{"email":"direct@example.com","code":"123456","username":"direct"}`, nil, 401)
	request("POST", "auth/apply", application(other, "direct", false), nil, 409)
	request("POST", "auth/apply", application(direct, "pending-user", false), nil, 409)
	request("POST", "auth/apply", application(direct, "writer", false), nil, 409)
	res := request("POST", "auth/apply", application(direct, "direct", false), nil, 200)
	if !strings.Contains(res.Body.String(), `"pending":false`) || len(mail) != 0 {
		t.Fatalf("免审注册不应发审批邮件 %s", res.Body)
	}
	signedIn := sessionCookie(t, res)
	state = request("GET", "session", "", signedIn, 200).Body.String()
	if !strings.Contains(state, `"username":"direct"`) || !strings.Contains(state, `"admin":false`) {
		t.Fatalf("免审注册未直接登录 %s", state)
	}
	request("PUT", "auth/password", `{"password":"secret"}`, signedIn, 204)
	request("POST", "auth/apply", application(direct, "unused", false), nil, 409)

	submit := application("closed@example.com", "closed", false)
	registration(false, false)
	request("POST", "auth/apply/code", address, nil, 403)
	request("POST", "auth/apply", submit, nil, 403)
	request("POST", "auth/review", `{"token":"`+token+`","approve":true}`, nil, 200)
	receive(other, "已通过")
	request("POST", "auth/login/password", creds, nil, 204)
	t.Setenv("USER_EMAIL", email)
	if _, err := auth.New(tx); err == nil {
		t.Fatal("不能把已有成员邮箱设为站长")
	}
}
