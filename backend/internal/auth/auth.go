package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/platform/validate"
	"github.com/redis/go-redis/v9"
	"gorm.io/gorm"
)

const (
	cookieName = "wiki_session"
	sessionTTL = 7 * 24 * time.Hour
)

type mailPurpose string

const (
	setupCode          mailPurpose = "初始化站长验证码"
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
	db         *gorm.DB
	setupToken string
	setupUntil time.Time
	publicURL  string
	secure     bool
	send       func(string, mailPurpose, string) error

	// shortcut: 验证码只在发码进程有效，多实例部署时需粘性路由或共享验证码。
	mu        sync.Mutex
	email     string // 从数据库加载，首次绑定后不再变更。
	codes     map[codeKey]*verification
	sendSince time.Time
	sendCount int
	redis     *redis.Client
	sessions  map[string]sessionExpiry
}

func New(db *gorm.DB) (*Auth, error) {
	a := &Auth{
		db:     db,
		secure: os.Getenv("COOKIE_SECURE") == "true",
		codes:  make(map[codeKey]*verification),
	}
	if raw := strings.TrimSpace(os.Getenv("WIKI_PUBLIC_URL")); raw != "" {
		u := validate.Origin(raw)
		if u == nil {
			return nil, errors.New("WIKI_PUBLIC_URL 应填写站点的 http(s) 域名和可选端口")
		}
		a.publicURL = u.Scheme + "://" + u.Host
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
	if a.send == nil || db == nil {
		return a, nil
	}
	if err := a.loadOwner(context.Background()); err != nil {
		return nil, fmt.Errorf("读取站长账号失败: %w", err)
	}
	if err := a.openSessions(); err != nil {
		return nil, err
	}
	if !a.loginEnabled() {
		a.setupToken = rand.Text()
		a.setupUntil = time.Now().Add(30 * time.Minute)
		log.Printf("站长初始化链接（30 分钟内有效，重启后失效，请勿转发）：%s/admin/setup#%s", a.publicURL, a.setupToken)
	}
	return a, nil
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

func (a *Auth) requestSession(r *http.Request) (*session, error) {
	cookie, _ := r.Cookie(cookieName)
	// 其他实例也可能已完成初始化。只在等待绑定时为会话和认证请求重新读取。
	authRequest := r.URL.Path == "/api/session" || strings.HasPrefix(r.URL.Path, "/api/auth/")
	if a.setupToken != "" && !a.loginEnabled() && (cookie != nil || authRequest) {
		if err := a.loadOwner(r.Context()); err != nil {
			return nil, err
		}
	}
	if cookie == nil || cookie.Value == "" || !a.loginEnabled() {
		return nil, nil
	}
	return a.lookupSession(r.Context(), cookie.Value)
}

func (a *Auth) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
			current, err := a.requestSession(r)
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
		next.ServeHTTP(w, r)
	})
}

type cookieOutput struct {
	Cookie http.Cookie `header:"Set-Cookie"`
}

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
	if !a.loginEnabled() {
		return settings, nil
	}
	if err := a.db.WithContext(ctx).Table("site_settings").Select("allow_registration, require_approval").
		Where("singleton").Take(&settings).Error; err != nil {
		return settings, huma.Error503ServiceUnavailable("读取注册设置失败")
	}
	if settings.RequireApproval && a.publicURL == "" {
		settings.AllowRegistration = false
	}
	return settings, nil
}

type CommentSettings struct {
	ArtalkServer string `json:"artalkServer,omitempty"`
	ArtalkSite   string `json:"artalkSite,omitempty"`
	CommentAdmin bool   `json:"commentAdmin,omitempty"`
}

func (a *Auth) Register(api huma.API, comments CommentSettings) {
	a.registerMembers(api)
	huma.Post(api, "/api/auth/setup/code", a.requestSetupCode)
	huma.Post(api, "/api/auth/setup", a.setup)
	type sessionOutput struct {
		Body struct {
			UserID int64 `json:"userId"`
			RegistrationSettings
			CommentSettings
			Admin             bool   `json:"admin"`
			Username          string `json:"username,omitempty"`
			Nickname          string `json:"nickname,omitempty"`
			Avatar            string `json:"avatar,omitempty"`
			SetupRequired     bool   `json:"setupRequired,omitempty"`
			LoginEnabled      bool   `json:"loginEnabled"`
			PasswordEnabled   bool   `json:"passwordEnabled"`
			PasswordNeedsCode bool   `json:"passwordNeedsCode,omitempty"`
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
		out.Body.LoginEnabled = a.loginEnabled()
		out.Body.SetupRequired = !out.Body.LoginEnabled && a.setupToken != ""
		if current, ok := ctx.Value(sessionKey{}).(*session); ok {
			out.Body.Username = current.Username
			out.Body.Nickname = current.Nickname
			out.Body.Avatar = current.Avatar
			out.Body.PasswordEnabled = current.PasswordEnabled
			out.Body.PasswordNeedsCode = time.Now().Unix() >= current.verifiedUntil
		} else if out.Body.LoginEnabled && a.db != nil {
			err := a.db.WithContext(ctx).Raw("SELECT EXISTS(SELECT FROM users WHERE NOT disabled AND salt <> '')").Scan(&out.Body.PasswordEnabled).Error
			if err != nil {
				return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
			}
		}
		out.Body.CommentSettings = comments
		out.Body.CommentAdmin = out.Body.Admin && comments.CommentAdmin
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
	if !a.loginEnabled() {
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

func (a *Auth) sendCode(email string, purpose mailPurpose) error {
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
		return huma.Error429TooManyRequests("验证码已发送，请稍后重试")
	}
	// 注册和初始化可向任意邮箱发码，限制每个进程每分钟的总发送量。
	if purpose == applyCode || purpose == setupCode {
		if now.Sub(a.sendSince) >= time.Minute {
			a.sendSince, a.sendCount = now, 0
		}
		if a.sendCount >= 20 {
			a.mu.Unlock()
			return huma.Error429TooManyRequests("发送过于频繁，请稍后重试")
		}
		a.sendCount++
	}
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		a.mu.Unlock()
		log.Print("生成验证码失败")
		return huma.Error503ServiceUnavailable("生成验证码失败")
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
		return huma.Error503ServiceUnavailable("验证码发送失败，请检查发信配置后重试")
	}
	return nil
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
