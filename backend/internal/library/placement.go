package library

import (
	"errors"
	"math"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type DocumentPlacement struct {
	BookID                   int64  `json:"bookId,omitempty" minimum:"0"`
	CategoryID               int64  `json:"categoryId,omitempty" minimum:"0"`
	Version                  int64  `json:"version" minimum:"1"`
	Access                   string `json:"access,omitempty" enum:"public,password,hidden"`
	Password                 string `json:"password,omitempty"`
	ExpectedPermission       string `json:"expectedPermission,omitempty" enum:"public,password,hidden"`
	ExpectedTargetPermission string `json:"expectedTargetPermission,omitempty" enum:"public,password,hidden"`
}

func createStandalone(db *gorm.DB, d NewDocument) (Document, error) {
	var doc Document
	if d.ParentID != nil || d.SectionID != nil {
		return doc, huma.Error422UnprocessableEntity("独立文档不能指定父文档或手册分组")
	}
	title := strings.TrimSpace(d.Title)
	if err := validateDocument(title, d.Content); err != nil {
		return doc, err
	}
	doc.Content = d.Content
	err := db.Raw(`INSERT INTO documents (user_id, category_id, title, content, html, visible)
		VALUES (?, nullif(?::bigint, 0), ?, ?, ?, false)`+returningSummary,
		auth.UserID(db.Statement.Context), d.CategoryID, title, d.Content, documentHTML(d.Content)).
		Scan(&doc.DocumentSummary).Error
	return doc, err
}

// 所有目录写入都先锁手册。跨手册移动按 ID 升序加锁，再锁文档并复核起点。
func lockDocument(tx *gorm.DB, id, destination int64) (DocumentSummary, error) {
	var current DocumentSummary
	userID := auth.UserID(tx.Statement.Context)
	var source Document
	if err := tx.Select("book_id").Where("user_id = ?", userID).Take(&source, id).Error; err != nil {
		return current, err
	}
	first, last := min(source.BookID, destination), max(source.BookID, destination)
	if first != 0 && first != last {
		if _, err := lockBook(tx, "book", first); err != nil {
			return current, err
		}
	}
	if last != 0 {
		if _, err := lockBook(tx, "book", last); err != nil {
			return current, err
		}
	}
	if err := tx.Model(&Document{}).Select(summaryFields).Where("user_id = ?", userID).
		Clauses(clause.Locking{Strength: "UPDATE"}).Take(&current, id).Error; err != nil {
		return current, err
	}
	if source.BookID != current.BookID {
		return current, huma.Error409Conflict("文档已移到其他位置，请刷新后重试")
	}
	return current, nil
}

func hasChildren(tx *gorm.DB, doc DocumentSummary) (bool, error) {
	var children bool
	err := tx.Raw("SELECT EXISTS (SELECT FROM documents WHERE book_id = ? AND parent_id = ?)", doc.BookID, doc.ID).Scan(&children).Error
	return children, err
}

// 普通阅读查询会过滤隐藏的祖先。移动时必须检查完整路径，并防止核对后上级权限又发生变化。
func inheritsRestriction(tx *gorm.DB, doc DocumentSummary) (bool, error) {
	var restricted bool
	err := tx.Raw(`WITH RECURSIVE parents(id) AS (
			SELECT ?::bigint
			UNION
			SELECT d.parent_id FROM documents d JOIN parents p ON d.id = p.id
		), locked AS (
			SELECT visible, view_pwd FROM documents WHERE id IN (SELECT id FROM parents) FOR SHARE
		)
		SELECT EXISTS (SELECT FROM books WHERE id = ? AND (NOT visible OR view_pwd <> ''))
			OR EXISTS (SELECT FROM locked WHERE NOT visible OR view_pwd <> '')`, doc.ParentID, doc.BookID).
		Scan(&restricted).Error
	return restricted, err
}

func (a Access) permission() string {
	if !a.Visible {
		return "hidden"
	}
	if a.PasswordProtected {
		return "password"
	}
	return "public"
}

func placeDocument(db *gorm.DB, id int64, target DocumentPlacement) (DocumentSummary, error) {
	var result DocumentSummary
	if target.BookID != 0 && target.CategoryID != 0 {
		return result, huma.Error422UnprocessableEntity("手册内的文档不能单独指定分类")
	}
	if target.BookID != 0 && target.ExpectedTargetPermission == "" {
		return result, huma.Error422UnprocessableEntity("请确认目标手册的访问权限")
	}
	err := db.Transaction(func(tx *gorm.DB) error {
		current, err := lockDocument(tx, id, target.BookID)
		if err != nil {
			return err
		}
		if current.Version != target.Version {
			return huma.Error409Conflict("文档已在别处修改，请刷新后重试")
		}
		// 单独改权限不会递增正文版本。移动时仍需核对用户看到的权限。
		if target.ExpectedPermission != "" && target.ExpectedPermission != current.permission() {
			return huma.Error409Conflict("文档访问权限已在别处修改，请刷新后重新确认")
		}
		if current.BookID == target.BookID && current.CategoryID == target.CategoryID {
			result = current
			return nil
		}
		if current.BookID != 0 {
			children, err := hasChildren(tx, current)
			if err != nil {
				return err
			}
			if children {
				return huma.Error409Conflict("请先移走子文档，再更改本文归属")
			}
			if current.Visible && target.Access == "" {
				restricted, err := inheritsRestriction(tx, current)
				if err != nil {
					return err
				}
				if restricted {
					return huma.Error409Conflict("移出后将不再受原手册或上级文档的访问限制，请确认移出后的权限")
				}
			}
		}
		var position int64
		if target.BookID != 0 {
			// lockDocument 已锁住目标手册，核对后到移动提交前权限不会再变。
			var book Access
			if err := tx.Table("books").Select(accessFields).Where("id = ?", target.BookID).Take(&book).Error; err != nil {
				return err
			}
			if target.ExpectedTargetPermission != book.permission() {
				return huma.Error409Conflict("目标手册访问权限已在别处修改，请刷新后重新确认")
			}
			last, err := lastRootPosition(tx, target.BookID)
			if err != nil {
				return err
			}
			position = min(last+1, math.MaxInt32)
		}
		// 在同一事务设置移动后的权限。若归属无效或路径冲突，权限变更也会回滚。
		if target.Access != "" {
			input := PermissionInput{Permission: target.Access, Password: target.Password}
			if _, err := setPermission(tx, "documents", id, input); err != nil {
				return err
			}
		}
		update := tx.Raw(`UPDATE documents SET book_id = nullif(?::bigint, 0), category_id = nullif(?::bigint, 0),
			parent_id = NULL, section_id = NULL, position = ?, slug = CASE WHEN ? THEN NULL ELSE slug END,
			version = version + 1, updated_at = now()
			WHERE id = ?`+returningSummary, target.BookID, target.CategoryID, position, target.BookID == 0,
			id).Scan(&result)
		var pgErr interface{ SQLState() string }
		if errors.Is(update.Error, gorm.ErrDuplicatedKey) || (errors.As(update.Error, &pgErr) && pgErr.SQLState() == "23505") {
			return huma.Error409Conflict("目标手册已使用这个文档路径，请先修改本文的自定义 Slug")
		}
		return affected(update)
	})
	return result, err
}
