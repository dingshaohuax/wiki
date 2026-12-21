package library

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"gorm.io/gorm"
)

type profileUpdate struct {
	Username *string `json:"username,omitempty" maxLength:"32"`
	ProfileDraft
}

type ProfileDraft struct {
	ThemeColor string `json:"themeColor,omitempty" enum:"blue,orange,pink,green"`
	Nickname   string `json:"nickname" maxLength:"80"`
	Bio        string `json:"bio" maxLength:"500"`
	Avatar     string `json:"avatar" maxLength:"2048"`
	Banner     string `json:"banner" maxLength:"2048"`
}

type Profile struct {
	GuestbookKey string `json:"guestbookKey"`
	ID           int64  `json:"id"`
	Username     string `json:"username"`
	ProfileDraft
}

func LoadProfile(db *gorm.DB, username string) (Profile, error) {
	if !auth.ValidUsername(username) {
		return Profile{}, gorm.ErrRecordNotFound
	}
	return loadProfile(db.Where("username = ?", username))
}

func loadUserProfile(db *gorm.DB, userID int64) (Profile, error) {
	return loadProfile(db.Where("id = ?", userID))
}

const guestbookKeySQL = "coalesce(nullif(legacy_guestbook, ''), id::text)"

// 只接受实际使用数字页面键的留言板。
func LoadGuestbookByID(db *gorm.DB, key string) (Profile, error) {
	id, err := strconv.ParseInt(key, 10, 64)
	if err != nil || id < 1 {
		return Profile{}, gorm.ErrRecordNotFound
	}
	return loadUserProfile(db.Where(guestbookKeySQL+" = ?", key), id)
}

func loadProfile(db *gorm.DB) (Profile, error) {
	var p Profile
	err := db.Table("users").Select("id, username, nickname, bio, avatar, banner, theme_color, " + guestbookKeySQL + " AS guestbook_key").Take(&p).Error
	if err == nil && p.Nickname == "" {
		p.Nickname = p.Username
	}
	return p, err
}

func checkUsername(db *gorm.DB, id int64, name string) error {
	if !auth.ValidUsername(name) || (strings.Contains(name, "-") && name != auth.Username(db.Statement.Context)) {
		return huma.Error422UnprocessableEntity("用户名格式不正确或属于系统保留地址")
	}
	var taken bool
	if err := db.Raw("SELECT EXISTS(SELECT FROM users WHERE username = ? AND id <> ?) OR EXISTS(SELECT FROM registration_requests WHERE username = ? AND expires_at > now())", name, id, name).Scan(&taken).Error; err != nil {
		return err
	}
	if taken {
		return huma.Error409Conflict("该用户名已被占用或正在审核中")
	}
	return nil
}

func registerProfile(member huma.API, db *gorm.DB) {
	const path = "/api/profile"
	huma.Get(member, path, func(ctx context.Context, _ *struct{}) (*body[Profile], error) {
		p, err := loadUserProfile(db.WithContext(ctx), auth.UserID(ctx))
		return &body[Profile]{p}, httpError(err)
	})
	huma.Get(member, path+"/username", func(ctx context.Context, in *struct {
		Username string `query:"username" required:"true" maxLength:"32"`
	}) (*struct{}, error) {
		return nil, httpError(checkUsername(db.WithContext(ctx), auth.UserID(ctx), in.Username))
	})
	huma.Put(member, path, func(ctx context.Context, in *body[profileUpdate]) (*body[Profile], error) {
		id := auth.UserID(ctx)
		p := in.Body.ProfileDraft
		p.Nickname = strings.TrimSpace(p.Nickname)
		p.Bio = strings.TrimSpace(p.Bio)
		p.Avatar = strings.TrimSpace(p.Avatar)
		p.Banner = strings.TrimSpace(p.Banner)
		if p.Nickname == "" || strings.ContainsAny(p.Nickname, "\x00\r\n") || strings.ContainsRune(p.Bio, 0) {
			return nil, huma.Error422UnprocessableEntity("请输入有效的昵称和简介")
		}
		if !validCover(p.Avatar, profileAvatar, id) || !validCover(p.Banner, profileBanner, id) {
			return nil, huma.Error422UnprocessableEntity("头像或横幅地址无效")
		}
		var saved Profile
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			fields := map[string]any{"nickname": p.Nickname, "bio": p.Bio, "avatar": p.Avatar, "banner": p.Banner}
			if p.ThemeColor != "" {
				fields["theme_color"] = p.ThemeColor
			}
			if name := in.Body.Username; name != nil {
				if err := auth.LockUsername(tx, *name); err != nil {
					return err
				}
				if err := checkUsername(tx, id, *name); err != nil {
					return err
				}
				fields["username"] = *name
			}
			result := tx.Table("users").Where("id = ? AND NOT disabled", id).Updates(fields)
			if errors.Is(result.Error, gorm.ErrDuplicatedKey) {
				return huma.Error409Conflict("该用户名已被占用")
			}
			if err := affected(result); err != nil {
				return err
			}
			var err error
			saved, err = loadUserProfile(tx, id)
			return err
		})
		return &body[Profile]{saved}, httpError(err)
	})
}
