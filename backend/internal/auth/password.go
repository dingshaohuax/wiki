package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"regexp"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"golang.org/x/crypto/argon2"
)

var usernamePattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}[a-z0-9]$`)

// 注册、站长初始化和网页路由共用同一组保留地址。
func ValidUsername(name string) bool {
	switch name {
	case "account", "admin", "api", "artalk", "article", "assets", "book", "books", "category",
		"covers", "doc", "guestbook", "mine", "recent", "review", "src":
		return false
	}
	return usernamePattern.MatchString(name)
}

type account struct {
	ID              int64
	Email           string
	IsAdmin         bool
	Username        string
	Nickname        string
	Avatar          string
	PasswordEnabled bool
	SessionVersion  string
}

func (c account) passwordPurpose() mailPurpose {
	if c.PasswordEnabled {
		return changePasswordCode
	}
	return setPasswordCode
}

func (a *Auth) loadAccount(ctx context.Context, field string, value any) (account, error) {
	var current account
	if a.db == nil {
		if value == a.email || value == int64(1) {
			current = account{ID: 1, Username: a.username, Email: a.email, IsAdmin: true}
		}
		return current, nil
	}
	err := a.db.WithContext(ctx).Table("users").Select("id, email, username, nickname, avatar, is_admin, salt <> '' AS password_enabled, session_version").
		Where("NOT disabled").Where(map[string]any{field: value}).Scan(&current).Error
	return current, err
}

func passwordHash(password, salt string) string {
	key := argon2.IDKey([]byte(password), []byte(salt), 2, 19*1024, 1, 32)
	return base64.RawStdEncoding.EncodeToString(key)
}

type passwordLoginInput struct {
	Body struct {
		Username string `json:"username"`
		Password string `json:"password" writeOnly:"true"`
	}
}

func (a *Auth) loginPassword(ctx context.Context, in *passwordLoginInput) (*cookieOutput, error) {
	if a.send == nil {
		return nil, huma.Error403Forbidden("站点未开启登录")
	}
	invalid := huma.Error401Unauthorized("用户名或密码有误")
	username := strings.TrimSpace(in.Body.Username)
	if a.db == nil || username == "" || strings.TrimSpace(in.Body.Password) == "" {
		return nil, invalid
	}
	// 同一账号的所有实例共享尝试次数，先占一次再计算哈希。
	var credential struct {
		ID                                 int64
		Salt, PasswordHash, SessionVersion string
	}
	db := a.db.WithContext(ctx)
	result := db.Raw(`UPDATE users
		SET attempts = CASE WHEN retry_at <= now() THEN 1 ELSE attempts + 1 END,
		    retry_at = CASE WHEN retry_at <= now() THEN now() + interval '1 minute' ELSE retry_at END
		WHERE username = ? AND NOT disabled AND salt <> '' AND (retry_at <= now() OR attempts < 5)
		RETURNING id, salt, password_hash, session_version`, username).Scan(&credential)
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	if result.RowsAffected == 0 {
		current, err := a.loadAccount(ctx, "username", username)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
		}
		if !current.PasswordEnabled {
			passwordHash(in.Body.Password, "unused")
			return nil, invalid
		}
		return nil, huma.Error429TooManyRequests("密码尝试次数过多，请稍后重试或使用邮箱验证码登录")
	}
	hash := passwordHash(in.Body.Password, credential.Salt)
	if subtle.ConstantTimeCompare([]byte(hash), []byte(credential.PasswordHash)) != 1 {
		return nil, invalid
	}
	result = db.Exec("UPDATE users SET attempts = 0, retry_at = '-infinity' WHERE id = ? AND NOT disabled AND session_version = ?", credential.ID, credential.SessionVersion)
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	if result.RowsAffected == 0 {
		return nil, invalid
	}
	return a.startSession(ctx, credential.ID, credential.SessionVersion, 0)
}

type updatePasswordInput struct {
	Body struct {
		Password string `json:"password" writeOnly:"true"`
		Code     string `json:"code,omitempty" writeOnly:"true"`
	}
}

func (a *Auth) updatePassword(ctx context.Context, in *updatePasswordInput) (*cookieOutput, error) {
	current, ok := ctx.Value(sessionKey{}).(*session)
	if !ok {
		return nil, huma.Error401Unauthorized("请先登录")
	}
	if strings.TrimSpace(in.Body.Password) == "" {
		return nil, huma.Error422UnprocessableEntity("密码不能为空")
	}
	if time.Now().Unix() >= current.verifiedUntil {
		if in.Body.Code == "" {
			return nil, huma.Error403Forbidden("请先验证账户邮箱")
		}
		if !a.consumeCode(current.Email, current.passwordPurpose(), in.Body.Code) {
			return nil, huma.Error403Forbidden("验证码有误或已失效")
		}
	}
	if a.db == nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	version, salt := rand.Text(), rand.Text()
	// 同一旧会话并发提交时，只允许第一次更新成功。
	result := a.db.WithContext(ctx).Exec(`UPDATE users SET salt = ?, password_hash = ?, session_version = ?,
		attempts = 0, retry_at = '-infinity' WHERE id = ? AND NOT disabled AND session_version = ?`,
		salt, passwordHash(in.Body.Password, salt), version, current.ID, current.SessionVersion)
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("保存密码失败，请稍后重试")
	}
	if result.RowsAffected == 0 {
		return nil, huma.Error409Conflict("账户设置已更新，请重新登录")
	}
	out, err := a.startSession(ctx, current.ID, version, 0)
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("密码已保存，会话更新失败，请重新登录")
	}
	return out, nil
}
