package library

import (
	"context"
	"os"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"gorm.io/gorm"
)

type SiteSettings struct {
	auth.RegistrationSettings
	Name     string `json:"name" maxLength:"80"`
	Brand    string `json:"brand" maxLength:"24"`
	Title    string `json:"title" maxLength:"80"`
	Subtitle string `json:"subtitle" maxLength:"200"`
	Icon     string `json:"icon" maxLength:"2048"`
	Banner   string `json:"banner" maxLength:"2048"`
}

func (SiteSettings) TableName() string { return "site_settings" }

func LoadSiteSettings(db *gorm.DB) (SiteSettings, error) {
	var settings SiteSettings
	err := db.Take(&settings).Error
	return settings, err
}

func registerSiteSettings(api, member, admin huma.API, db *gorm.DB) {
	const path = "/api/site-settings"
	huma.Get(api, path, func(ctx context.Context, _ *struct{}) (*body[SiteSettings], error) {
		settings, err := LoadSiteSettings(db.WithContext(ctx))
		return &body[SiteSettings]{settings}, httpError(err)
	})
	huma.Put(admin, path, func(ctx context.Context, in *body[SiteSettings]) (*body[SiteSettings], error) {
		s := &in.Body
		s.Name = strings.TrimSpace(s.Name)
		s.Brand = strings.TrimSpace(s.Brand)
		s.Title = strings.TrimSpace(s.Title)
		s.Subtitle = strings.TrimSpace(s.Subtitle)
		s.Icon = strings.TrimSpace(s.Icon)
		s.Banner = strings.TrimSpace(s.Banner)
		if s.Name == "" || s.Brand == "" || s.Title == "" {
			return nil, huma.Error422UnprocessableEntity("站点名称、顶栏名称和首页标题不能为空")
		}
		if !validCover(s.Icon, siteIcon, 1) {
			return nil, huma.Error422UnprocessableEntity("站点图标地址无效")
		}
		if !validCover(s.Banner, siteBanner, 1) {
			return nil, huma.Error422UnprocessableEntity("首页横幅地址无效")
		}
		if s.AllowRegistration && s.RequireApproval && strings.TrimSpace(os.Getenv("WIKI_PUBLIC_URL")) == "" {
			return nil, huma.Error422UnprocessableEntity("启用注册审核前，请配置 WIKI_PUBLIC_URL 并重启服务")
		}
		// 显式写入空值，允许清空副标题和恢复默认图片。
		result := db.WithContext(ctx).Where("singleton").Select("*").Updates(s)
		return in, affected(result)
	})

	// 文档偏好与公开站点配置共用一行，单独读写，避免相互覆盖。
	const documentPath = "/api/admin/document-settings"
	type documentSettings struct {
		ReferenceAssets bool `json:"referenceAssets"`
	}
	huma.Get(member, documentPath, func(ctx context.Context, _ *struct{}) (*body[documentSettings], error) {
		var out body[documentSettings]
		err := db.WithContext(ctx).Table("site_settings").Select("reference_assets").
			Where("singleton").Take(&out.Body).Error
		return &out, httpError(err)
	})
	huma.Put(admin, documentPath, func(ctx context.Context, in *body[documentSettings]) (*body[documentSettings], error) {
		result := db.WithContext(ctx).Table("site_settings").Where("singleton").
			Update("reference_assets", in.Body.ReferenceAssets)
		return in, affected(result)
	})
}
