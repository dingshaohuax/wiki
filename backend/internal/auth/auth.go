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

type codePurpose string

const (
	loginCode          codePurpose = "登录"
	setPasswordCode    codePurpose = "设置密码"
	changePasswordCode codePurpose = "修改密码"
	changeUsernameCode codePurpose = "修改用户名"
)

type Auth struct {
	db           *gorm.DB
	email        string
	artalkServer string
	artalkSite   string
	Comments     *artalk.Client
	secure       bool
	send         func(codePurpose, string) error

	// shortcut: 验证码只在发码进程有效，多实例部署时需粘性路由或共享验证码。
	mu       sync.Mutex
	code     string
	sentAt   time.Time
	tries    int
	redis    *redis.Client
	sessions map[string]sessionExpiry
}

func New(db *gorm.DB) (*Auth, error) {
	a := &Auth{
		db:     db,
		email:  strings.TrimSpace(os.Getenv("USER_EMAIL")),
		secure: os.Getenv("COOKIE_SECURE") == "true",
	}
	// 浏览器只接收公开地址和站点名，管理凭据留在服务端。
	if server := strings.TrimSpace(os.Getenv("ARTALK_SERVER")); server != "" {
		u, err := url.Parse(server)
		if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") ||
			u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
			return nil, errors.New("ARTALK_SERVER 应填写公开的 http(s) 域名和可选端口")
		}
		a.artalkServer = u.Scheme + "://" + u.Host
		a.artalkSite = cmp.Or(strings.TrimSpace(os.Getenv("ARTALK_SITE")), "Wiki Comments")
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
			a.Comments = artalk.New(a.artalkServer, a.artalkSite, name, email, password)
		}
	}
	if a.email == "" {
		return a, nil
	}
	if !validAddress(a.email) {
		return nil, errors.New("USER_EMAIL 应为完整邮箱地址")
	}
	if os.Getenv("AUTH_LOG_CODE") == "true" {
		a.send = func(purpose codePurpose, code string) error {
			log.Printf("本地%s验证码 %s，5 分钟内有效", purpose, code)
			return nil
		}
	} else if os.Getenv("EMAIL_SMTP_HOST") != "" {
		send, err := smtpSender(a.email)
		if err != nil {
			return nil, err
		}
		a.send = send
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

type sessionKey struct{}

type session struct {
	account
	key           string
	verifiedUntil int64
}

func IsAdmin(ctx context.Context) bool {
	return ctx.Value(sessionKey{}) != nil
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

func (a *Auth) cookie(token string, maxAge int) *cookieOutput {
	return &cookieOutput{Cookie: http.Cookie{
		Name: cookieName, Value: token, MaxAge: maxAge, Path: "/api/",
		HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteLaxMode,
	}}
}

func (a *Auth) Register(api huma.API) {
	type sessionOutput struct {
		Body struct {
			Admin             bool   `json:"admin"`
			Username          string `json:"username,omitempty"`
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
		out.Body.Admin = IsAdmin(ctx)
		out.Body.LoginEnabled = a.send != nil
		if current, ok := ctx.Value(sessionKey{}).(*session); ok {
			out.Body.Username = current.Username
			out.Body.PasswordEnabled = current.PasswordEnabled
			out.Body.PasswordNeedsCode = time.Now().Unix() >= current.verifiedUntil
		} else if out.Body.LoginEnabled {
			account, err := a.loadAccount(ctx)
			if err != nil {
				return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
			}
			out.Body.PasswordEnabled = account.PasswordEnabled
		}
		out.Body.ArtalkServer = a.artalkServer
		out.Body.ArtalkSite = a.artalkSite
		out.Body.CommentAdmin = out.Body.Admin && a.Comments != nil
		return out, nil
	})
	huma.Post(api, "/api/auth/code", a.requestCode)
	huma.Post(api, "/api/auth/login", a.login)
	huma.Post(api, "/api/auth/login/password", a.loginPassword)
	huma.Put(api, "/api/auth/password", a.updateAccount)
	huma.Post(api, "/api/auth/password/code", func(ctx context.Context, in *struct {
		UsernameOnly bool `query:"usernameOnly"`
	}) (*struct{}, error) {
		current, ok := ctx.Value(sessionKey{}).(*session)
		if !ok {
			return nil, huma.Error401Unauthorized("请先登录")
		}
		purpose := setPasswordCode
		if in.UsernameOnly {
			purpose = changeUsernameCode
		} else if current.PasswordEnabled {
			purpose = changePasswordCode
		}
		go a.sendCode(purpose)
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

func (a *Auth) requestCode(_ context.Context, in *codeInput) (*struct{}, error) {
	if a.send == nil {
		return nil, huma.Error403Forbidden("站点未开启登录")
	}
	// 统一响应，避免通过邮件发送耗时或冷却提示猜测管理员邮箱。
	if strings.EqualFold(in.Body.Email, a.email) {
		go a.sendCode(loginCode)
	}
	return nil, nil
}

func (a *Auth) sendCode(purpose codePurpose) {
	a.mu.Lock()
	if time.Since(a.sentAt) < time.Minute {
		a.mu.Unlock()
		return
	}
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		a.mu.Unlock()
		log.Print("生成验证码失败")
		return
	}
	code := fmt.Sprintf("%06d", n)
	a.code, a.sentAt, a.tries = code, time.Now(), 5
	a.mu.Unlock()
	if err := a.send(purpose, code); err != nil {
		log.Printf("发送%s验证码失败：%v", purpose, err)
		a.mu.Lock()
		a.tries = 0
		a.mu.Unlock()
	}
}

type loginInput struct {
	Body struct {
		Email string `json:"email" format:"email" maxLength:"254"`
		Code  string `json:"code" pattern:"^[0-9]{6}$"`
	}
}

func (a *Auth) consumeCode(email, code string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.tries == 0 || time.Since(a.sentAt) >= 5*time.Minute || !strings.EqualFold(email, a.email) {
		return false
	}
	a.tries--
	if subtle.ConstantTimeCompare([]byte(code), []byte(a.code)) != 1 {
		return false
	}
	// 已用掉的验证码无法再次验证，允许刚登录的管理员立即发起下一次验证。
	a.code, a.tries, a.sentAt = "", 0, time.Time{}
	return true
}

func (a *Auth) login(ctx context.Context, in *loginInput) (*cookieOutput, error) {
	if !a.consumeCode(in.Body.Email, in.Body.Code) {
		return nil, huma.Error401Unauthorized("邮箱或验证码有误，或验证码已失效")
	}
	account, err := a.loadAccount(ctx)
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	return a.startSession(ctx, account.SessionVersion, time.Now().Add(10*time.Minute).Unix())
}

func (a *Auth) startSession(ctx context.Context, version string, verifiedUntil int64) (*cookieOutput, error) {
	token := rand.Text()
	if err := a.replaceSession(ctx, a.sessionKey(token, version), verifiedUntil); err != nil {
		return nil, huma.Error503ServiceUnavailable("登录服务暂时不可用")
	}
	return a.cookie(token, int(sessionTTL.Seconds())), nil
}
