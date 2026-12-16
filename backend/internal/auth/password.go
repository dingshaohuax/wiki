package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"golang.org/x/crypto/argon2"
)

// 公开会话只需要知道密码是否已设置。换管理员邮箱时，新邮箱不能继承旧密码。
func (a *Auth) passwordSalt(ctx context.Context) (string, error) {
	if a.db == nil {
		return "", nil
	}
	var salt string
	err := a.db.WithContext(ctx).Raw("SELECT salt FROM wiki_admin_auth WHERE singleton AND email = ?",
		strings.ToLower(a.email)).Scan(&salt).Error
	return salt, err
}

func passwordHash(password, salt string) string {
	key := argon2.IDKey([]byte(password), []byte(salt), 2, 19*1024, 1, 32)
	return base64.RawStdEncoding.EncodeToString(key)
}

type passwordLoginInput struct {
	Body struct {
		Email    string `json:"email" format:"email" maxLength:"254"`
		Password string `json:"password" writeOnly:"true"`
	}
}

func (a *Auth) loginPassword(ctx context.Context, in *passwordLoginInput) (*cookieOutput, error) {
	if a.send == nil {
		return nil, huma.Error403Forbidden("站点未开启登录")
	}
	invalid := huma.Error401Unauthorized("邮箱或密码有误")
	if a.db == nil || utf8.RuneCountInString(in.Body.Password) > 128 {
		return nil, invalid
	}
	// 单管理员的所有实例共享尝试次数，先占一次再计算哈希。限流不影响验证码登录。
	var credential struct{ Salt, PasswordHash string }
	db := a.db.WithContext(ctx)
	result := db.Raw(`UPDATE wiki_admin_auth
		SET attempts = CASE WHEN retry_at <= now() THEN 1 ELSE attempts + 1 END,
		    retry_at = CASE WHEN retry_at <= now() THEN now() + interval '1 minute' ELSE retry_at END
		WHERE singleton AND email = ? AND salt <> '' AND (retry_at <= now() OR attempts < 5)
		RETURNING salt, password_hash`, strings.ToLower(a.email)).Scan(&credential)
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	if result.RowsAffected == 0 {
		salt, err := a.passwordSalt(ctx)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
		}
		if salt == "" {
			return nil, invalid
		}
		return nil, huma.Error429TooManyRequests("密码尝试次数过多，请稍后重试或使用邮箱验证码登录")
	}
	// 不因邮箱不匹配跳过哈希计算，避免通过响应时间猜出管理员邮箱。
	hash := passwordHash(in.Body.Password, credential.Salt)
	if subtle.ConstantTimeCompare([]byte(hash), []byte(credential.PasswordHash)) != 1 || !strings.EqualFold(in.Body.Email, a.email) {
		return nil, invalid
	}
	result = db.Exec("UPDATE wiki_admin_auth SET attempts = 0, retry_at = '-infinity' WHERE singleton AND salt = ?", credential.Salt)
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	if result.RowsAffected == 0 {
		return nil, invalid
	}
	return a.startSession(ctx, credential.Salt, 0)
}

type setPasswordInput struct {
	Body struct {
		Password string `json:"password" writeOnly:"true"`
		Code     string `json:"code,omitempty" writeOnly:"true"`
	}
}

func (a *Auth) setPassword(ctx context.Context, in *setPasswordInput) (*cookieOutput, error) {
	current, ok := ctx.Value(sessionKey{}).(*session)
	if !ok {
		return nil, huma.Error401Unauthorized("请先登录")
	}
	password := in.Body.Password
	if n := utf8.RuneCountInString(password); n < 15 || n > 128 || strings.TrimSpace(password) == "" || strings.ContainsAny(password, "\r\n") {
		return nil, huma.Error422UnprocessableEntity("请输入 15 至 128 个字符的密码，不能全为空格或包含换行")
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
	// 同一旧会话并发提交时，只允许第一次更新成功。
	email, salt := strings.ToLower(a.email), rand.Text()
	result := a.db.WithContext(ctx).Exec(`UPDATE wiki_admin_auth
		SET email = ?, salt = ?, password_hash = ?, attempts = 0, retry_at = '-infinity'
		WHERE singleton AND (CASE WHEN email = ? THEN salt ELSE '' END) = ?`,
		email, salt, passwordHash(password, salt), email, current.salt)
	if result.Error != nil {
		return nil, huma.Error503ServiceUnavailable("保存密码失败，请稍后重试")
	}
	if result.RowsAffected == 0 {
		return nil, huma.Error409Conflict("密码已更新，请重新登录")
	}
	out, err := a.startSession(ctx, salt, 0)
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("密码已保存，会话更新失败，请重新登录")
	}
	return out, nil
}
