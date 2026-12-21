package auth

import (
	"errors"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2/humatest"
)

func TestSetupLinkAndDelivery(t *testing.T) {
	const email = "owner@example.com"
	var attempts int
	a := &Auth{
		setupToken: "initial",
		setupUntil: time.Now().Add(time.Minute),
		codes:      make(map[codeKey]*verification),
		send: func(to string, purpose mailPurpose, code string) error {
			attempts++
			if to != email || purpose != setupCode {
				t.Fatal("初始化邮件的收件人或用途错误")
			}
			if attempts == 1 {
				return errors.New("SMTP unavailable")
			}
			return nil
		},
	}
	_, api := humatest.New(t)
	a.Register(api, CommentSettings{})
	post := func(path string, body map[string]string, want int) {
		t.Helper()
		if got := api.Post("/api/auth/setup"+path, body).Code; got != want {
			t.Fatalf("初始化%s响应码 %d，期望 %d", path, got, want)
		}
	}

	body := map[string]string{"email": "Owner@example.com"}
	post("/code", body, 422)
	body["token"] = ""
	post("/code", body, 403)
	body["token"] = a.setupToken
	post("/code", body, 503)
	if len(a.codes) != 0 {
		t.Fatal("发信失败时不应保留验证码")
	}
	post("/code", body, 204)
	post("/code", body, 429)
	a.setupUntil = time.Now().Add(-time.Second)
	post("/code", body, 403)
	body["username"] = "editor"
	body["code"] = a.codes[codeKey{email, setupCode}].code
	post("", body, 403)
	if attempts != 2 {
		t.Fatalf("实际发信 %d 次，期望 2 次", attempts)
	}
}
