package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/platform/validate"
	"gorm.io/gorm"
)

func (a *Auth) ownerEmail() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.email
}

func (a *Auth) loginEnabled() bool {
	return a.send != nil && a.ownerEmail() != ""
}

func (a *Auth) loadOwner(ctx context.Context) error {
	var email string
	if err := a.db.WithContext(ctx).Raw("SELECT email FROM users WHERE id = 1 AND is_admin").Scan(&email).Error; err != nil {
		return err
	}
	// 并发初始化时，较早读到的空结果不能覆盖已绑定的邮箱。
	if email != "" {
		a.mu.Lock()
		a.email = strings.ToLower(email)
		a.mu.Unlock()
	}
	return nil
}

type setupCodeInput struct {
	Body struct {
		Token string `json:"token" maxLength:"128" writeOnly:"true"`
		Email string `json:"email" format:"email" maxLength:"254"`
	}
}

type setupInput struct {
	Body struct {
		Token    string `json:"token" maxLength:"128" writeOnly:"true"`
		Username string `json:"username" maxLength:"32"`
		Email    string `json:"email" format:"email" maxLength:"254"`
		Code     string `json:"code" pattern:"^[0-9]{6}$" writeOnly:"true"`
	}
}

func (a *Auth) checkSetup(token, email string) error {
	if a.loginEnabled() {
		return huma.Error409Conflict("站长已初始化，请直接登录")
	}
	if a.setupToken == "" || !time.Now().Before(a.setupUntil) ||
		subtle.ConstantTimeCompare([]byte(token), []byte(a.setupToken)) != 1 {
		return huma.Error403Forbidden("初始化链接无效或已过期")
	}
	if !validate.Email(email) {
		return huma.Error422UnprocessableEntity("请输入有效邮箱")
	}
	return nil
}

func (a *Auth) requestSetupCode(_ context.Context, in *setupCodeInput) (*struct{}, error) {
	email := strings.ToLower(in.Body.Email)
	if err := a.checkSetup(in.Body.Token, email); err != nil {
		return nil, err
	}
	return nil, a.sendCode(email, setupCode)
}

func (a *Auth) setup(ctx context.Context, in *setupInput) (*cookieOutput, error) {
	email := strings.ToLower(in.Body.Email)
	if err := a.checkSetup(in.Body.Token, email); err != nil {
		return nil, err
	}
	username := strings.TrimSpace(in.Body.Username)
	if !ValidUsername(username) {
		return nil, huma.Error422UnprocessableEntity("用户名格式不正确或属于系统保留地址")
	}
	if !a.consumeCode(email, setupCode, in.Body.Code) {
		return nil, huma.Error401Unauthorized("邮箱或验证码有误，或验证码已失效")
	}

	// 只允许首次创建站长或绑定 demo.sql 预留的账号，并发初始化只有一次能成功。
	version := rand.Text()
	result := a.db.WithContext(ctx).Exec(`INSERT INTO users (id, is_admin, email, username, session_version)
		VALUES (1, true, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, username = EXCLUDED.username,
			session_version = EXCLUDED.session_version
		WHERE users.is_admin AND users.email = '' AND users.salt = '' AND NOT users.disabled`, email, username, version)
	if errors.Is(result.Error, gorm.ErrDuplicatedKey) {
		return nil, huma.Error422UnprocessableEntity("用户名或邮箱已被占用")
	}
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("初始化失败，请稍后重试")
	}
	if result.RowsAffected == 0 {
		return nil, huma.Error409Conflict("站长已初始化，请直接登录")
	}
	a.mu.Lock()
	a.email = email
	a.mu.Unlock()
	out, err := a.startSession(ctx, 1, version, time.Now().Add(10*time.Minute).Unix())
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("站长已初始化，请返回首页用邮箱验证码登录")
	}
	return out, nil
}
