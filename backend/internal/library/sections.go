package library

import (
	"context"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"gorm.io/gorm"
)

type SectionTitle struct {
	Title string `json:"title" maxLength:"120"`
}

type NewSection struct {
	BookID int64 `json:"bookId" minimum:"1"`
	SectionTitle
}

func registerSections(member huma.API, db *gorm.DB) {
	huma.Post(member, "/api/sections", func(ctx context.Context, in *body[NewSection]) (*body[Section], error) {
		return saveSection(db.WithContext(ctx), 0, in.Body.BookID, in.Body.Title)
	}, created)
	huma.Put(member, "/api/sections/{id}", func(ctx context.Context, in *update[SectionTitle]) (*body[Section], error) {
		return saveSection(db.WithContext(ctx), in.ID, 0, in.Body.Title)
	})
	huma.Delete(member, "/api/sections/{id}", func(ctx context.Context, in *itemID) (*struct{}, error) {
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			if _, err := lockBook(tx, "section", in.ID); err != nil {
				return err
			}
			// 外键只清空 section_id，保留原有的文档顺序和层级。
			return affected(tx.Delete(&Section{}, in.ID))
		})
		return nil, httpError(err)
	})
	for _, kind := range []string{"document", "section"} {
		huma.Put(member, "/api/"+kind+"s/{id}/move", func(ctx context.Context, in *update[MoveDocument]) (*body[DocumentList], error) {
			list, err := moveEntry(db.WithContext(ctx), kind, in.ID, in.Body)
			return &body[DocumentList]{list}, httpError(err)
		})
	}
}

func saveSection(db *gorm.DB, id, bookID int64, title string) (*body[Section], error) {
	title = strings.TrimSpace(title)
	if title == "" || strings.ContainsRune(title, 0) {
		return nil, huma.Error422UnprocessableEntity("请输入有效的分组名称")
	}
	var out body[Section]
	if id != 0 {
		result := db.Raw("UPDATE book_sections SET title = ? WHERE id = ? AND "+ownedBook+" RETURNING id, book_id, title, position", title, id, auth.UserID(db.Statement.Context)).Scan(&out.Body)
		return &out, affected(result)
	}
	err := db.Transaction(func(tx *gorm.DB) error {
		if _, err := lockBook(tx, "book", bookID); err != nil {
			return err
		}
		last, err := lastRootPosition(tx, bookID)
		if err != nil {
			return err
		}
		out.Body = Section{BookID: bookID, Title: title, Position: int32(last + 1)}
		return tx.Create(&out.Body).Error
	})
	return &out, httpError(err)
}
