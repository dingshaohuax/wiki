package library

import (
	"bytes"
	_ "embed"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/url"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"github.com/jackc/pgx/v5"
	_ "golang.org/x/image/webp"
	"gorm.io/gorm"
)

//go:embed schema.sql
var schema string

// Init 允许集成测试使用独立的临时 schema。直接用 psql 执行脚本时默认使用 wiki。
func Init(db *gorm.DB, namespace string) error {
	name := pgx.Identifier{namespace}.Sanitize()
	return db.Exec(strings.ReplaceAll(schema, `"wiki"`, name)).Error
}

type CategoryDraft struct {
	Name        string `json:"name" maxLength:"80"`
	Description string `json:"description" maxLength:"500"`
	Cover       string `json:"cover" maxLength:"2048"`
}

type Category struct {
	ID int64 `json:"id"`
	CategoryDraft
}

func (Category) TableName() string { return "categories" }

type BookDraft struct {
	CategoryID  int64  `json:"categoryId" minimum:"1"`
	Title       string `json:"title" maxLength:"120"`
	Description string `json:"description" maxLength:"500"`
	Cover       string `json:"cover" maxLength:"2048"`
	Path        string `json:"path" maxLength:"80" pattern:"^[a-z0-9]+(-[a-z0-9]+)*$"`
	Position    int32  `json:"position"`
}

type BookInput struct {
	BookDraft
	Visible *bool `json:"visible,omitempty"` // 兼容旧版手册表单。省略时新建默认公开，编辑保留原权限。
}

type Access struct {
	Visible           bool `json:"visible"`
	PasswordProtected bool `json:"passwordProtected" gorm:"->"`
}

type Book struct {
	ID int64 `json:"id"`
	BookDraft
	Access
}

func (Book) TableName() string { return "books" }

type DocumentDraft struct {
	Title    string `json:"title" maxLength:"180"`
	Content  string `json:"content" maxLength:"2000000"`
	Position int32  `json:"position,omitempty"` // 兼容旧客户端，目录顺序由移动接口维护。
}

type DocumentSummary struct {
	ID       int64   `json:"id"`
	BookID   int64   `json:"bookId"`
	ParentID *int64  `json:"parentId"`
	Slug     *string `json:"slug"`
	Access
	Locked    bool      `json:"locked,omitempty" gorm:"-"`
	Title     string    `json:"title"`
	Position  int32     `json:"position"`
	Version   int64     `json:"version"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type Document struct {
	DocumentSummary
	Content string `json:"content"`
}

func (Document) TableName() string { return "documents" }

func validateCoverImage(data []byte) error {
	if len(data) > dogecloud.MaxCoverSize {
		return huma.Error413RequestEntityTooLarge("封面图片不能超过 5 MiB")
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return huma.Error422UnprocessableEntity("请选择有效的 JPG、PNG、GIF 或静态 WebP 图片")
	}
	if int64(config.Width)*int64(config.Height) > 20_000_000 {
		return huma.Error422UnprocessableEntity("封面图片不能超过 2000 万像素")
	}
	if _, _, err := image.Decode(bytes.NewReader(data)); err != nil {
		return huma.Error422UnprocessableEntity("封面图片损坏，请重新选择")
	}
	return nil
}

func validExternalURL(cover string) bool {
	if cover == "" {
		return true
	}
	u, err := url.Parse(cover)
	if err != nil || strings.Contains(cover, "\\") {
		return false
	}
	return (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil
}
