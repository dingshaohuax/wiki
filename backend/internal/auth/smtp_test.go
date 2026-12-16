package auth

import (
	"context"
	"io"
	"mime"
	"net/mail"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2/humatest"
)

func TestCodeEmail(t *testing.T) {
	const email = "admin@example.com"
	for _, tc := range []struct {
		current *session
		path    string
		subject string
		intro   string
	}{
		{nil, "/api/auth/code", "Wiki 登录验证码", "登录验证码为"},
		{&session{}, "/api/auth/password/code", "Wiki 设置密码验证码", "您正在设置密码，验证码为"},
		{&session{account: account{PasswordEnabled: true}}, "/api/auth/password/code", "Wiki 修改密码验证码", "您正在修改密码，验证码为"},
		{&session{}, "/api/auth/password/code?usernameOnly=true", "Wiki 修改用户名验证码", "您正在修改用户名，验证码为"},
	} {
		t.Run(tc.subject, func(t *testing.T) {
			sent := make(chan string, 1)
			a := &Auth{email: email, send: func(purpose codePurpose, code string) error {
				sent <- codeEmail("wiki@example.com", email, purpose, code)
				return nil
			}}
			_, api := humatest.New(t)
			a.Register(api)
			if tc.current == nil {
				api.Post(tc.path, map[string]string{"email": email})
			} else {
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
				if err != nil || !strings.HasPrefix(string(body), tc.intro+" "+a.code+"，5 分钟内有效。") {
					t.Fatalf("验证码邮件正文有误 %q，错误 %v", body, err)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("未收到验证码邮件")
			}
		})
	}
}
