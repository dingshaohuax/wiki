package auth

import (
	"context"
	"fmt"
	"io"
	"mime"
	"net/mail"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2/humatest"
)

func TestVerificationCodes(t *testing.T) {
	sent := make(map[codeKey]string)
	a := &Auth{codes: make(map[codeKey]*verification), send: func(to string, purpose mailPurpose, code string) error {
		sent[codeKey{to, purpose}] = code
		return nil
	}}
	const first, second = "one@example.com", "two@example.com"
	a.sendCode(first, loginCode)
	code := sent[codeKey{first, loginCode}]
	if a.consumeCode(second, loginCode, code) || a.consumeCode(first, applyCode, code) {
		t.Fatal("验证码不可跨邮箱或用途使用")
	}
	a.sendCode(second, loginCode)
	for i := range 21 {
		a.sendCode(fmt.Sprintf("applicant%d@example.com", i), applyCode)
	}
	if len(sent) != 22 || !a.consumeCode(first, loginCode, code) || a.consumeCode(first, loginCode, code) {
		t.Fatal("申请发码超限、影响登录或验证码被重复消费")
	}
	for range 5 {
		a.consumeCode(second, loginCode, "wrong")
	}
	if a.consumeCode(second, loginCode, sent[codeKey{second, loginCode}]) {
		t.Fatal("同一验证码尝试超限后应失效")
	}
}

func TestCodeEmail(t *testing.T) {
	const email = "admin@example.com"
	for _, tc := range []struct {
		current *session
		path    string
		subject string
		intro   string
	}{
		{nil, "/api/auth/code", "Wiki 登录验证码", "登录验证码为"},
		{nil, "/api/auth/setup/code", "Wiki 初始化站长验证码", "您正在初始化站长，验证码为"},
		{&session{account: account{Email: email}}, "/api/auth/password/code", "Wiki 设置密码验证码", "您正在设置密码，验证码为"},
		{&session{account: account{Email: email, PasswordEnabled: true}}, "/api/auth/password/code", "Wiki 修改密码验证码", "您正在修改密码，验证码为"},
	} {
		t.Run(tc.subject, func(t *testing.T) {
			sent := make(chan string, 1)
			var sentCode string
			a := &Auth{setupToken: "setup", setupUntil: time.Now().Add(time.Minute), codes: make(map[codeKey]*verification), send: func(to string, purpose mailPurpose, code string) error {
				sentCode = code
				sent <- emailMessage("wiki@example.com", to, purpose, code)
				return nil
			}}
			_, api := humatest.New(t)
			a.Register(api, CommentSettings{})
			switch tc.path {
			case "/api/auth/code":
				a.sendCode(email, loginCode)
			case "/api/auth/setup/code":
				api.Post(tc.path, map[string]string{"token": "setup", "email": email})
			default:
				ctx := context.WithValue(t.Context(), sessionKey{}, tc.current)
				api.PostCtx(ctx, tc.path)
			}
			select {
			case raw := <-sent:
				msg, err := mail.ReadMessage(strings.NewReader(raw))
				if err != nil {
					t.Fatal(err)
				}
				subject, err := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject"))
				if err != nil || subject != tc.subject {
					t.Fatalf("邮件主题 = %q，期望 %q，错误 %v", subject, tc.subject, err)
				}
				body, err := io.ReadAll(msg.Body)
				if err != nil || msg.Header.Get("To") != email || !strings.HasPrefix(string(body), tc.intro+" "+sentCode+"，5 分钟内有效。") {
					t.Fatalf("验证码邮件正文有误 %q，错误 %v", body, err)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("未收到验证码邮件")
			}
		})
	}
}
