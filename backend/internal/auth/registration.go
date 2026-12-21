package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/platform/validate"
	"gorm.io/gorm"
)

// 注册与改名跨两张表检查占用，按目标用户名串行处理。
func LockUsername(tx *gorm.DB, username string) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", username).Error
}

type member struct {
	ID             int64     `json:"id"`
	Email          string    `json:"email"`
	Username       string    `json:"username"`
	IsAdmin        bool      `json:"isAdmin"`
	Disabled       bool      `json:"disabled"`
	StorageLimitMB *int      `json:"storageLimitMB,omitempty"`
	CreatedAt      time.Time `json:"createdAt"`
}

func (a *Auth) registerMembers(api huma.API) {
	huma.Post(api, "/api/auth/apply/code", func(ctx context.Context, in *codeInput) (*struct{}, error) {
		settings, err := a.registrationSettings(ctx)
		if err != nil {
			return nil, err
		}
		if !settings.AllowRegistration {
			return nil, huma.Error403Forbidden("站点未开放注册申请")
		}
		email := strings.ToLower(in.Body.Email)
		if !validate.Email(email) {
			return nil, huma.Error422UnprocessableEntity("请输入有效邮箱")
		}
		go a.sendCode(email, applyCode)
		return nil, nil
	})
	huma.Post(api, "/api/auth/apply", a.apply)
	huma.Post(api, "/api/auth/review", a.review)
	admin := Protected(api, true)
	type usersOutput struct {
		Body struct {
			Users          []member `json:"users"`
			DefaultLimitMB int      `json:"defaultLimitMB"`
		}
	}
	huma.Get(admin, "/api/admin/users", func(ctx context.Context, _ *struct{}) (*usersOutput, error) {
		out := &usersOutput{}
		db := a.db.WithContext(ctx)
		if err := db.Table("site_settings").Select("default_limit_mb").Where("singleton").
			Row().Scan(&out.Body.DefaultLimitMB); err != nil {
			return nil, huma.Error503ServiceUnavailable("读取默认存储配额失败")
		}
		if err := db.Table("users").Select("id, email, username, is_admin, disabled, created_at, storage_limit_mb").
			Order("id").Scan(&out.Body.Users).Error; err != nil {
			return nil, huma.Error503ServiceUnavailable("读取用户失败")
		}
		return out, nil
	})
	huma.Put(admin, "/api/admin/users/{id}", func(ctx context.Context, in *struct {
		ID   int64 `path:"id" minimum:"1"`
		Body struct {
			Disabled bool `json:"disabled"`
		}
	}) (*struct{}, error) {
		if in.ID == UserID(ctx) {
			return nil, huma.Error403Forbidden("不能停用管理员")
		}
		result := a.db.WithContext(ctx).Exec("UPDATE users SET disabled = ?, session_version = ? WHERE id = ? AND NOT is_admin",
			in.Body.Disabled, rand.Text(), in.ID)
		if result.Error != nil {
			return nil, huma.Error503ServiceUnavailable("更新用户失败")
		}
		if result.RowsAffected == 0 {
			return nil, huma.Error404NotFound("用户不存在")
		}
		return nil, nil
	})
}

type applicationInput struct {
	Body struct {
		Email    string `json:"email" format:"email" maxLength:"254"`
		Username string `json:"username" maxLength:"32"`
		Code     string `json:"code" pattern:"^[0-9]{6}$"`
		Reason   string `json:"reason,omitempty" maxLength:"500"`
	}
}

type applicationOutput struct {
	Cookie string `header:"Set-Cookie"`
	Body   struct {
		Pending bool `json:"pending"`
	}
}

// 审核凭证只以摘要入库，管理员换邮箱后旧链接失效。
func (a *Auth) reviewHash(token string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(a.ownerEmail()+"\x00"+token)))
}

func (a *Auth) apply(ctx context.Context, in *applicationInput) (*applicationOutput, error) {
	settings, err := a.registrationSettings(ctx)
	if err != nil {
		return nil, err
	}
	if !settings.AllowRegistration {
		return nil, huma.Error403Forbidden("站点未开放注册申请")
	}
	username := strings.TrimSpace(in.Body.Username)
	if !ValidUsername(username) {
		return nil, huma.Error422UnprocessableEntity("用户名格式不正确或属于系统保留地址")
	}
	reason := strings.TrimSpace(in.Body.Reason)
	if (settings.RequireApproval && reason == "") || strings.ContainsRune(reason, 0) {
		return nil, huma.Error422UnprocessableEntity("请填写申请理由")
	}
	email := strings.ToLower(in.Body.Email)
	if !a.consumeCode(email, applyCode, in.Body.Code) {
		return nil, huma.Error401Unauthorized("邮箱或验证码有误，或验证码已失效")
	}
	token := rand.Text()
	hash := a.reviewHash(token)
	db := a.db.WithContext(ctx)
	if err := db.Exec("DELETE FROM registration_requests WHERE expires_at <= now()").Error; err != nil {
		return nil, huma.Error503ServiceUnavailable("注册服务暂时不可用")
	}
	var userID int64
	var version string
	err = db.Transaction(func(tx *gorm.DB) error {
		if err := LockUsername(tx, username); err != nil {
			return err
		}
		// 两种模式都先占用邮箱和用户名，避免切换模式时抢占待审申请。
		if err := tx.Exec(`INSERT INTO registration_requests (email, username, reason, token_hash, expires_at)
			VALUES (?, ?, ?, ?, now() + interval '24 hours')`, email, username, reason, hash).Error; err != nil {
			return err
		}
		if !settings.RequireApproval {
			version = rand.Text()
			result := tx.Raw(`WITH direct AS (
				DELETE FROM registration_requests WHERE token_hash = ? RETURNING email, username
			) INSERT INTO users (email, username, session_version)
			SELECT email, username, ? FROM direct ON CONFLICT DO NOTHING RETURNING id`, hash, version).Scan(&userID)
			if result.Error == nil && result.RowsAffected == 0 {
				return gorm.ErrDuplicatedKey
			}
			return result.Error
		}
		var registered bool
		if err := tx.Raw("SELECT EXISTS(SELECT FROM users WHERE email = ? OR username = ?)", email, username).Scan(&registered).Error; err != nil {
			return err
		}
		if registered {
			return gorm.ErrDuplicatedKey
		}
		return nil
	})
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		return nil, huma.Error409Conflict("该用户名或邮箱已注册，或已有待审核的申请")
	}
	if err != nil {
		return nil, huma.Error503ServiceUnavailable("提交申请失败")
	}
	out := &applicationOutput{}
	out.Body.Pending = settings.RequireApproval
	if !out.Body.Pending {
		session, err := a.startSession(ctx, userID, version, time.Now().Add(10*time.Minute).Unix())
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("账号已注册，请用邮箱验证码登录")
		}
		out.Cookie = session.Cookie.String()
		return out, nil
	}
	content := fmt.Sprintf("%s 申请以用户名 %s 加入 Wiki。请在 24 小时内打开以下链接查看申请并决定是否通过。请勿转发链接。\r\n%s/review#%s", email, username, a.publicURL, token)
	if err := a.send(a.ownerEmail(), reviewMail, content); err != nil {
		log.Printf("发送审核邮件失败：%v", err)
		if err := a.db.WithContext(context.WithoutCancel(ctx)).Exec("DELETE FROM registration_requests WHERE token_hash = ?", hash).Error; err != nil {
			log.Printf("撤销未送达的申请失败：%v", err)
		}
		return nil, huma.Error503ServiceUnavailable("通知管理员失败，请稍后重试")
	}
	return out, nil
}

type reviewInput struct {
	Body struct {
		Token   string `json:"token" minLength:"1" maxLength:"128"`
		Approve *bool  `json:"approve,omitempty"`
	}
}

type reviewOutput struct {
	Body struct {
		Email    string `json:"email"`
		Username string `json:"username"`
		Reason   string `json:"reason"`
	}
}

func (a *Auth) review(ctx context.Context, in *reviewInput) (*reviewOutput, error) {
	if a.publicURL == "" || !a.loginEnabled() {
		return nil, huma.Error403Forbidden("站点暂时无法审核注册申请")
	}
	hash := a.reviewHash(in.Body.Token)
	db := a.db.WithContext(ctx)
	out := &reviewOutput{}
	decision := in.Body.Approve
	query := db.Raw("SELECT email, username, reason FROM registration_requests WHERE token_hash = ? AND expires_at > now()", hash)
	if decision != nil {
		// 删除申请和开通账号必须同时成功，重复提交拿不到已删除的申请。
		query = db.Raw(`WITH pending AS (
			DELETE FROM registration_requests WHERE token_hash = ? AND expires_at > now() RETURNING email, username, reason
		), accepted AS (
			INSERT INTO users (email, username, session_version) SELECT email, username, ? FROM pending WHERE ?
		) SELECT email, username, reason FROM pending`, hash, rand.Text(), *decision)
	}
	if err := query.Scan(&out.Body).Error; err != nil {
		return nil, huma.Error503ServiceUnavailable("审核服务暂时不可用")
	}
	if out.Body.Email == "" {
		return nil, huma.Error410Gone("审核链接已失效或已处理")
	}
	if decision != nil {
		message := "你的 Wiki 注册申请未通过。"
		if *decision {
			message = "你的 Wiki 注册申请已通过。请用申请邮箱获取登录验证码。\r\n" + a.publicURL + "/" + out.Body.Username
		}
		if err := a.send(out.Body.Email, resultMail, message); err != nil {
			log.Printf("发送审核结果失败：%v", err)
		}
	}
	return out, nil
}
