package library

import (
	"context"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"gorm.io/gorm"
)

type RecentDocument struct {
	Username     string     `json:"username"`
	ID           int64      `json:"id"`
	Title        string     `json:"title"`
	Slug         *string    `json:"slug"`
	BookTitle    string     `json:"bookTitle"`
	BookCover    string     `json:"bookCover,omitempty"`
	BookPath     string     `json:"bookPath"`
	CategoryName string     `json:"categoryName,omitempty"`
	Excerpt      string     `json:"excerpt"`
	Image        string     `json:"image,omitempty"`
	CreatedAt    *time.Time `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`
	Version      int64      `json:"version"`
}

type RecentDocuments struct {
	Documents  []RecentDocument `json:"documents"`
	NextCursor string           `json:"nextCursor"`
}

func registerRecentDocuments(api huma.API, db *gorm.DB) {
	type recentInput struct {
		Username string `query:"username" maxLength:"32"`
		Edited   bool   `query:"edited"`
		Query    string `query:"q"`
		Cursor   string `query:"cursor"`
	}
	huma.Get(api, "/api/documents/recent", func(ctx context.Context, in *recentInput) (*body[RecentDocuments], error) {
		const pageSize = 10
		// 旧文档没有创建时间，统一排在末尾，仍可按 ID 继续翻页。
		sortTime := "COALESCE(documents.created_at, '-infinity'::timestamptz)"
		var out body[RecentDocuments]
		q := db.WithContext(ctx)
		if in.Edited {
			if auth.UserID(ctx) == 0 || in.Username != auth.Username(ctx) {
				return nil, huma.Error403Forbidden("只能查看自己的最近编辑")
			}
			sortTime = "documents.updated_at"
			q = documentsWithOwner(q).Where("documents.user_id = ?", auth.UserID(ctx))
		} else {
			q = PublicDocuments(q)
		}
		q = q.Select(`documents.id, documents.title, slug, documents.created_at, updated_at, version, u.username,
			left(content, 16384) AS excerpt, b.title AS book_title, b.path AS book_path, b.cover AS book_cover,
			(SELECT name FROM categories WHERE id = coalesce(b.category_id, documents.category_id)) AS category_name`)
		if in.Username != "" {
			q = q.Where("u.username = ?", in.Username)
		}
		if term := strings.TrimSpace(in.Query); term != "" {
			if in.Username == "" {
				q = q.Where("strpos(lower(concat_ws(chr(10), documents.title, b.title, '@' || u.username, u.nickname)), lower(?)) > 0", term)
			} else {
				q = q.Where("strpos(lower(documents.title), lower(?)) > 0", term)
			}
		}
		if in.Cursor != "" {
			date, rawID, _ := strings.Cut(in.Cursor, ",")
			id, err := strconv.ParseInt(rawID, 10, 64)
			if err != nil || id < 1 {
				return nil, huma.Error422UnprocessableEntity("无效的分页游标")
			}
			var before *time.Time
			if date != "" {
				t, err := time.Parse(time.RFC3339Nano, date)
				if err != nil {
					return nil, huma.Error422UnprocessableEntity("无效的分页游标")
				}
				before = &t
			}
			q = q.Where("("+sortTime+", documents.id) < (COALESCE(?::timestamptz, '-infinity'), ?)", before, id)
		}
		err := q.Order(sortTime + " DESC, documents.id DESC").Limit(pageSize + 1).Find(&out.Body.Documents).Error
		if err != nil {
			return nil, httpError(err)
		}
		if len(out.Body.Documents) > pageSize {
			out.Body.Documents = out.Body.Documents[:pageSize]
			last := out.Body.Documents[pageSize-1]
			date := ""
			if in.Edited {
				date = last.UpdatedAt.UTC().Format(time.RFC3339Nano)
			} else if last.CreatedAt != nil {
				date = last.CreatedAt.UTC().Format(time.RFC3339Nano)
			}
			out.Body.NextCursor = date + "," + strconv.FormatInt(last.ID, 10)
		}
		for i := range out.Body.Documents {
			doc := &out.Body.Documents[i]
			doc.Excerpt, doc.Image = documentPreview(doc.Excerpt)
		}
		return &out, nil
	})
}
