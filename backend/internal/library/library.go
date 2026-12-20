package library

import (
	_ "embed"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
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
	UserID int64 `json:"-"`
	ID     int64 `json:"id"`
	CategoryDraft
}

func (Category) TableName() string { return "categories" }

type BookDraft struct {
	CategoryID  int64  `json:"categoryId" required:"false" minimum:"0" gorm:"default:null"`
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
	UserID   int64  `json:"-"`
	ID       int64  `json:"id"`
	Username string `json:"username" gorm:"->"`
	BookDraft
	Access
}

func (Book) TableName() string { return "books" }

type Section struct {
	ID       int64  `json:"id"`
	BookID   int64  `json:"bookId"`
	Title    string `json:"title"`
	Position int32  `json:"position"`
}

func (Section) TableName() string { return "book_sections" }

type DocumentDraft struct {
	Title    string `json:"title" maxLength:"180"`
	Content  string `json:"content" maxLength:"2000000"`
	Position int32  `json:"position,omitempty"` // 兼容旧客户端，目录顺序由移动接口维护。
}

type DocumentSummary struct {
	ID         int64   `json:"id"`
	BookID     int64   `json:"bookId"`
	CategoryID int64   `json:"categoryId" gorm:"default:null"`
	SectionID  *int64  `json:"sectionId"`
	ParentID   *int64  `json:"parentId"`
	Slug       *string `json:"slug"`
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

// PostgreSQL 文本字段不能存储空字符。
func containsNUL(fields ...string) bool {
	for _, field := range fields {
		if strings.ContainsRune(field, 0) {
			return true
		}
	}
	return false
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
