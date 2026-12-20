package auth

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/artalk"
	"github.com/redis/go-redis/v9"
	"gorm.io/gorm"
)

const (
	cookieName = "wiki_session"
	sessionTTL = 7 * 24 * time.Hour
)

type mailPurpose string

const (
	loginCode          mailPurpose = "登录验证码"
	setPasswordCode    mailPurpose = "设置密码验证码"
	changePasswordCode mailPurpose = "修改密码验证码"
	applyCode          mailPurpose = "申请验证码"
	reviewMail         mailPurpose = "新成员申请"
	resultMail         mailPurpose = "申请结果"
)

type codeKey struct {
	email   string
	purpose mailPurpose
}

type verification struct {
	code   string
	sentAt time.Time
	tries  int
}

type Auth struct {
	db           *gorm.DB
	email        string
	username     string
	publicURL    string
	artalkServer string
	artalkSite   string
	Comments     *artalk.Client
	secure       bool
	send         func(string, mailPurpose, string) error

	// shortcut: 验证码只在发码进程有效，多实例部署时需粘性路由或共享验证码。
	mu         sync.Mutex
	codes      map[codeKey]*verification
	applySince time.Time
	applyCount int
	redis      *redis.Client
	sessions   map[string]sessionExpiry
}

func New(db *gorm.DB) (*Auth, error) {
	a := &Auth{
		db:       db,
		email:    strings.ToLower(strings.TrimSpace(os.Getenv("USER_EMAIL"))),
		username: strings.TrimSpace(os.Getenv("USER_USERNAME")),
		secure:   os.Getenv("COOKIE_SECURE") == "true",
		codes:    make(map[codeKey]*verification),
	}
	// 浏览器只接收公开地址和站点名，管理凭据留在服务端。
	if server := strings.TrimSpace(os.Getenv("ARTALK_SERVER")); server != "" {
		u := siteOrigin(server)
		if u == nil {
			return nil, errors.New("ARTALK_SERVER 应填写公开的 http(s) 域名和可选端口")
		}
		a.artalkServer = u.Scheme + "://" + u.Host
		a.artalkSite = cmp.Or(strings.TrimSpace(os.Getenv("ARTALK_SITE")), "Wiki")
		name := strings.TrimSpace(os.Getenv("ARTALK_ADMIN_NAME"))
		email := strings.TrimSpace(os.Getenv("ARTALK_ADMIN_EMAIL"))
		password := os.Getenv("ARTALK_ADMIN_PASSWORD")
		if name != "" || email != "" || password != "" {
			if !validAddress(email) || password == "" {
				return nil, errors.New("评论管理需要 ARTALK_ADMIN_EMAIL 和 ARTALK_ADMIN_PASSWORD")
			}
			if host := u.Hostname(); u.Scheme != "https" && host != "localhost" && host != "127.0.0.1" && host != "::1" {
				return nil, errors.New("远程评论管理需要 HTTPS")
			}
		}
		a.Comments = artalk.New(a.artalkServer, a.artalkSite, name, email, password)
	}
	if raw := strings.TrimSpace(os.Getenv("WIKI_PUBLIC_URL")); raw != "" {
		u := siteOrigin(raw)
		if u == nil {
			return nil, errors.New("WIKI_PUBLIC_URL 应填写站点的 http(s) 域名和可选端口")
		}
		a.publicURL = u.Scheme + "://" + u.Host
	}
	if a.email == "" {
		return a, nil
	}
	if !ValidUsername(a.username) {
		return nil, errors.New("请配置 USER_USERNAME，使用 2–32 位小写字母、数字或连字符，首位为字母、末位不能是连字符，且不能使用系统保留名")
	}
	if !validAddress(a.email) {
		return nil, errors.New("USER_EMAIL 应为完整邮箱地址")
	}
	if os.Getenv("AUTH_LOG_CODE") == "true" {
		a.send = func(to string, purpose mailPurpose, content string) error {
			log.Printf("本地%s %s（收件人 %s）", purpose, content, to)
			return nil
		}
	} else if os.Getenv("EMAIL_SMTP_HOST") != "" {
		send, err := smtpSender()
		if err != nil {
			return nil, err
		}
		a.send = send
	}
	if db != nil {
		// 站长固定占用 1 号账号。更换联系邮箱要清除旧凭据，不能接管已有成员或改动已发布的用户名。
		result := db.Exec(`INSERT INTO users (id, is_admin, email, username, session_version)
			VALUES (1, true, ?, ?, ?)
			ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, username = EXCLUDED.username,
				salt = '', password_hash = '', session_version = EXCLUDED.session_version,
				attempts = 0, retry_at = '-infinity'
			WHERE users.is_admin AND users.email <> EXCLUDED.email
				AND (users.email = '' OR users.username = EXCLUDED.username)`, a.email, a.username, rand.Text())
		if result.Error != nil {
			return nil, fmt.Errorf("初始化站长失败，请检查 USER_EMAIL 和 USER_USERNAME 是否已被占用: %w", result.Error)
		}
		if result.RowsAffected == 0 {
			var ok bool
			if err := db.Raw("SELECT EXISTS(SELECT FROM users WHERE is_admin AND email = ? AND username = ?)", a.email, a.username).Scan(&ok).Error; err != nil {
				return nil, err
			}
			if !ok {
				return nil, errors.New("USER_USERNAME 与已注册的站长用户名不一致，请使用原用户名")
			}
		}
	}
	if a.send != nil {
		if err := a.openSessions(); err != nil {
			return nil, err
		}
	}
	return a, nil
}

func validAddress(s string) bool {
	addr, err := mail.ParseAddress(s)
	return err == nil && addr.Address == s && !strings.ContainsAny(s, "\r\n")
}

func siteOrigin(s string) *url.URL {
	u, err := url.Parse(s)
	if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") ||
		u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil
	}
	return u
}

type sessionKey struct{}

type session struct {
	account
	key           string
	verifiedUntil int64
}

func IsAdmin(ctx context.Context) bool {
	current, ok := ctx.Value(sessionKey{}).(*session)
	return ok && current.IsAdmin
}

func Username(ctx context.Context) string {
	if current, ok := ctx.Value(sessionKey{}).(*session); ok {
		return current.Username
	}
	return ""
}

func UserID(ctx context.Context) int64 {
	if current, ok := ctx.Value(sessionKey{}).(*session); ok {
		return current.ID
	}
	return 0
}

// Protected 仅检查登录和站点角色。内容操作必须另外核对作者。
func Protected(api huma.API, adminOnly bool) huma.API {
	group := huma.NewGroup(api)
	group.UseMiddleware(func(ctx huma.Context, next func(huma.Context)) {
		if UserID(ctx.Context()) == 0 {
			huma.WriteErr(api, ctx, http.StatusUnauthorized, "请先登录")
		} else if adminOnly && !IsAdmin(ctx.Context()) {
			huma.WriteErr(api, ctx, http.StatusForbidden, "仅站长可操作")
		} else {
			next(ctx)
		}
	})
	return group
}

func (a *Auth) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
			if cookie, err := r.Cookie(cookieName); err == nil && cookie.Value != "" && a.send != nil {
				current, err := a.lookupSession(r.Context(), cookie.Value)
				if err != nil {
					w.Header().Set("Content-Type", "application/problem+json")
					w.WriteHeader(http.StatusServiceUnavailable)
					json.NewEncoder(w).Encode(huma.Error503ServiceUnavailable("登录服务暂时不可用"))
					return
				}
				if current != nil {
					r = r.WithContext(context.WithValue(r.Context(), sessionKey{}, current))
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

type cookieOutput struct {
	Cookie http.Cookie `header:"Set-Cookie"`
}

			Nickname          string `json:"nickname,omitempty"`
func (a *Auth) cookie(token string, maxAge int) *cookieOutput {
	return &cookieOutput{Cookie: http.Cookie{
		Name: cookieName, Value: token, MaxAge: maxAge, Path: "/api/",
		HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteLaxMode,
	}}
}

type RegistrationSettings struct {
	AllowRegistration bool `json:"allowRegistration"`
	RequireApproval   bool `json:"requireApproval"`
}

func (a *Auth) registrationSettings(ctx context.Context) (RegistrationSettings, error) {
	var settings RegistrationSettings
	if a.db == nil || a.send == nil {
		return settings, nil
	}
	if err := a.db.WithContext(ctx).Table("site_settings").Select("allow_registration, require_approval").
			out.Body.Nickname = current.Nickname
		Where("singleton").Take(&settings).Error; err != nil {
		return settings, huma.Error503ServiceUnavailable("读取注册设置失败")
	}
	if settings.RequireApproval && a.publicURL == "" {
		settings.AllowRegistration = false
	}
	return settings, nil
}

func (a *Auth) Register(api huma.API) {
	a.registerMembers(api)
	type sessionOutput struct {
		Body struct {
			UserID int64 `json:"userId"`
			RegistrationSettings
			Admin             bool   `json:"admin"`
			Username          string `json:"username,omitempty"`
			Avatar            string `json:"avatar,omitempty"`
			LoginEnabled      bool   `json:"loginEnabled"`
			PasswordEnabled   bool   `json:"passwordEnabled"`
			PasswordNeedsCode bool   `json:"passwordNeedsCode,omitempty"`
			ArtalkServer      string `json:"artalkServer,omitempty"`
			ArtalkSite        string `json:"artalkSite,omitempty"`
			CommentAdmin      bool   `json:"commentAdmin,omitempty"`
		}
	}
	huma.Get(api, "/api/session", func(ctx context.Context, _ *struct{}) (*sessionOutput, error) {
		out := &sessionOutput{}
		out.Body.UserID = UserID(ctx)
		settings, err := a.registrationSettings(ctx)
		if err != nil {
			return nil, err
		}
		out.Body.RegistrationSettings = settings
		out.Body.Admin = IsAdmin(ctx)
		out.Body.LoginEnabled = a.send != nil
		if current, ok := ctx.Value(sessionKey{}).(*session); ok {
			out.Body.Username = current.Username
			out.Body.Avatar = current.Avatar
			out.Body.PasswordEnabled = current.PasswordEnabled
			out.Body.PasswordNeedsCode = time.Now().Unix() >= current.verifiedUntil
		} else if out.Body.LoginEnabled && a.db != nil {
			err := a.db.WithContext(ctx).Raw("SELECT EXISTS(SELECT FROM users WHERE NOT disabled AND salt <> '')").Scan(&out.Body.PasswordEnabled).Error
			if err != nil {
				return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
			}
		}
		out.Body.ArtalkServer = a.artalkServer
		out.Body.ArtalkSite = a.artalkSite
		out.Body.CommentAdmin = out.Body.Admin && a.Comments.CanManage()
		return out, nil
	})
	huma.Post(api, "/api/auth/code", a.requestCode)
	huma.Post(api, "/api/auth/login", a.login)
	huma.Post(api, "/api/auth/login/password", a.loginPassword)
	huma.Put(api, "/api/auth/password", a.updatePassword)
	huma.Post(api, "/api/auth/password/code", func(ctx context.Context, _ *struct{}) (*struct{}, error) {
		current, ok := ctx.Value(sessionKey{}).(*session)
		if !ok {
			return nil, huma.Error401Unauthorized("请先登录")
		}
		go a.sendCode(current.Email, current.passwordPurpose())
		return nil, nil
	})
	huma.Post(api, "/api/auth/logout", func(ctx context.Context, _ *struct{}) (*cookieOutput, error) {
		if err := a.replaceSession(ctx, "", 0); err != nil {
			return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
		}
		return a.cookie("", -1), nil
	})
}

type codeInput struct {
	Body struct {
		Email string `json:"email" format:"email" maxLength:"254"`
	}
}

func (a *Auth) requestCode(ctx context.Context, in *codeInput) (*struct{}, error) {
	if a.send == nil {
		return nil, huma.Error403Forbidden("站点未开启登录")
	}
	email := strings.ToLower(in.Body.Email)
	account, err := a.loadAccount(ctx, "email", email)
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	// 统一响应，避免通过邮件发送耗时或冷却提示猜测账号。
	if account.ID != 0 {
		go a.sendCode(email, loginCode)
	}
	return nil, nil
}

func (a *Auth) sendCode(email string, purpose mailPurpose) {
	key := codeKey{email, purpose}
	a.mu.Lock()
	now := time.Now()
	for k, v := range a.codes {
		if now.Sub(v.sentAt) >= 5*time.Minute {
			delete(a.codes, k)
		}
	}
	if current := a.codes[key]; current != nil && now.Sub(current.sentAt) < time.Minute {
		a.mu.Unlock()
		return
	}
	// 申请可向任意邮箱发码，限制每个进程每分钟的总发送量。
	if purpose == applyCode {
		if now.Sub(a.applySince) >= time.Minute {
			a.applySince, a.applyCount = now, 0
		}
		if a.applyCount >= 20 {
			a.mu.Unlock()
			return
		}
		a.applyCount++
	}
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		a.mu.Unlock()
		log.Print("生成验证码失败")
		return
	}
	v := &verification{fmt.Sprintf("%06d", n), now, 5}
	a.codes[key] = v
	a.mu.Unlock()
	if err := a.send(email, purpose, v.code); err != nil {
		log.Printf("发送%s失败：%v", purpose, err)
		a.mu.Lock()
		if a.codes[key] == v {
			delete(a.codes, key)
		}
		a.mu.Unlock()
	}
}

type loginInput struct {
	Body struct {
		Email string `json:"email" format:"email" maxLength:"254"`
		Code  string `json:"code" pattern:"^[0-9]{6}$"`
	}
}

func (a *Auth) consumeCode(email string, purpose mailPurpose, code string) bool {
	key := codeKey{email, purpose}
	a.mu.Lock()
	defer a.mu.Unlock()
	v := a.codes[key]
	if v == nil || v.tries == 0 || time.Since(v.sentAt) >= 5*time.Minute {
		return false
	}
	v.tries--
	if subtle.ConstantTimeCompare([]byte(code), []byte(v.code)) != 1 {
		return false
	}
	delete(a.codes, key)
	return true
}

func (a *Auth) login(ctx context.Context, in *loginInput) (*cookieOutput, error) {
	email := strings.ToLower(in.Body.Email)
	invalid := huma.Error401Unauthorized("邮箱或验证码有误，或验证码已失效")
	if !a.consumeCode(email, loginCode, in.Body.Code) {
		return nil, invalid
	}
	account, err := a.loadAccount(ctx, "email", email)
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	if account.ID == 0 {
		return nil, invalid
	}
	return a.startSession(ctx, account.ID, account.SessionVersion, time.Now().Add(10*time.Minute).Unix())
}

func (a *Auth) startSession(ctx context.Context, userID int64, version string, verifiedUntil int64) (*cookieOutput, error) {
	token := fmt.Sprintf("%d.%s", userID, rand.Text())
	if err := a.replaceSession(ctx, a.sessionKey(token, version), verifiedUntil); err != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	return a.cookie(token, int(sessionTTL.Seconds())), nil
}
