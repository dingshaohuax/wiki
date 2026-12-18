package library

import (
	"context"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"gorm.io/gorm"
)

type ProfileDraft struct {
	Nickname string `json:"nickname" maxLength:"80"`
	Bio      string `json:"bio" maxLength:"500"`
	Avatar   string `json:"avatar" maxLength:"2048"`
	Banner   string `json:"banner" maxLength:"2048"`
}

type Profile struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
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

func loadProfile(db *gorm.DB) (Profile, error) {
	var p Profile
	err := db.Table("users").Select("id, username, nickname, bio, avatar, banner").Take(&p).Error
	if err == nil && p.Nickname == "" {
		p.Nickname = p.Username
	}
	return p, err
}

func registerProfile(member huma.API, db *gorm.DB) {
	const path = "/api/profile"
	huma.Get(member, path, func(ctx context.Context, _ *struct{}) (*body[Profile], error) {
		p, err := loadUserProfile(db.WithContext(ctx), auth.UserID(ctx))
		return &body[Profile]{p}, httpError(err)
	})
	huma.Put(member, path, func(ctx context.Context, in *body[ProfileDraft]) (*body[Profile], error) {
		id := auth.UserID(ctx)
		p := in.Body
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
		result := db.WithContext(ctx).Table("users").Where("id = ? AND NOT disabled", id).Select("*").Updates(&p)
		return &body[Profile]{Profile{ID: id, Username: auth.Username(ctx), ProfileDraft: p}}, affected(result)
	})
}
