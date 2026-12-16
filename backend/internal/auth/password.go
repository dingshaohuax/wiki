package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"golang.org/x/crypto/argon2"
)

type account struct {
	Username        string
	PasswordEnabled bool
	SessionVersion  string
}

// 管理员邮箱决定凭据归属。首次使用或更换邮箱时，从默认用户名开始。
func (a *Auth) loadAccount(ctx context.Context) (account, error) {
	current := account{Username: "admin"}
	if a.db == nil {
		return current, nil
	}
	err := a.db.WithContext(ctx).Raw(`SELECT username, salt <> '' AS password_enabled, session_version
		FROM users WHERE singleton AND email = ?`, strings.ToLower(a.email)).Scan(&current).Error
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
	// 单管理员的所有实例共享尝试次数，先占一次再计算哈希。限流不影响验证码登录。
	var credential struct{ Username, Salt, PasswordHash, SessionVersion string }
	db := a.db.WithContext(ctx)
	result := db.Raw(`UPDATE users
		SET attempts = CASE WHEN retry_at <= now() THEN 1 ELSE attempts + 1 END,
		    retry_at = CASE WHEN retry_at <= now() THEN now() + interval '1 minute' ELSE retry_at END
		WHERE singleton AND email = ? AND salt <> '' AND (retry_at <= now() OR attempts < 5)
		RETURNING username, salt, password_hash, session_version`, strings.ToLower(a.email)).Scan(&credential)
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	if result.RowsAffected == 0 {
		current, err := a.loadAccount(ctx)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
		}
		if !current.PasswordEnabled {
			return nil, invalid
		}
		return nil, huma.Error429TooManyRequests("密码尝试次数过多，请稍后重试或使用邮箱验证码登录")
	}
	// 用户名不匹配时也计算哈希，避免通过响应时间猜出用户名。
	hash := passwordHash(in.Body.Password, credential.Salt)
	if subtle.ConstantTimeCompare([]byte(hash), []byte(credential.PasswordHash)) != 1 || username != credential.Username {
		return nil, invalid
	}
	result = db.Exec("UPDATE users SET attempts = 0, retry_at = '-infinity' WHERE singleton AND session_version = ?", credential.SessionVersion)
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	if result.RowsAffected == 0 {
		return nil, invalid
	}
	return a.startSession(ctx, credential.SessionVersion, 0)
}

type updateAccountInput struct {
	Body struct {
		Username *string `json:"username,omitempty"`
		Password *string `json:"password,omitempty" writeOnly:"true"`
		Code     string  `json:"code,omitempty" writeOnly:"true"`
	}
}

func (a *Auth) updateAccount(ctx context.Context, in *updateAccountInput) (*cookieOutput, error) {
	current, ok := ctx.Value(sessionKey{}).(*session)
	if !ok {
		return nil, huma.Error401Unauthorized("请先登录")
	}
	username := current.Username
	if in.Body.Username != nil {
		username = strings.TrimSpace(*in.Body.Username)
		if username == "" || strings.ContainsAny(username, "\x00\r\n") {
			return nil, huma.Error422UnprocessableEntity("请输入有效的用户名")
		}
	}
	password := in.Body.Password
	if password == nil && username == current.Username {
		return nil, huma.Error422UnprocessableEntity("请修改用户名或输入新密码")
	}
	if password != nil && strings.TrimSpace(*password) == "" {
		return nil, huma.Error422UnprocessableEntity("密码不能为空")
	}
	if time.Now().Unix() >= current.verifiedUntil {
		if in.Body.Code == "" {
			return nil, huma.Error403Forbidden("请先验证管理员邮箱")
		}
		if !a.consumeCode(a.email, in.Body.Code) {
			return nil, huma.Error403Forbidden("验证码有误或已失效")
		}
	}
	if a.db == nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	email, version := strings.ToLower(a.email), rand.Text()
	updates := map[string]any{
		"email": email, "username": username, "session_version": version,
		"attempts": 0, "retry_at": "-infinity",
	}
	if password != nil {
		salt := rand.Text()
		updates["salt"], updates["password_hash"] = salt, passwordHash(*password, salt)
	} else if !current.PasswordEnabled {
		// 新邮箱只设置用户名时，不能继承旧管理员的密码。
		updates["salt"], updates["password_hash"] = "", ""
	}
	// 同一旧会话并发提交时，只允许第一次更新成功。
	result := a.db.WithContext(ctx).Table("users").
		Where("singleton AND (CASE WHEN email = ? THEN session_version ELSE '' END) = ?", email, current.SessionVersion).
		Updates(updates)
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("保存账户设置失败，请稍后重试")
	}
	if result.RowsAffected == 0 {
		return nil, huma.Error409Conflict("账户设置已更新，请重新登录")
	}
	out, err := a.startSession(ctx, version, 0)
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("账户设置已保存，会话更新失败，请重新登录")
	}
	return out, nil
}
