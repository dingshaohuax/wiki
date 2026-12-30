package library

import (
	"context"
	"database/sql"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"gorm.io/gorm"
)

const blockUUID = `[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`

var blockMarker = regexp.MustCompile(`(?m)^[ \t]*:::(?:secret|wiki-block)\{(` + blockUUID + `)\}[ \t]*(?P<cr>\r?)$`)
var validBlockID = regexp.MustCompile("^" + blockUUID + "$")

// 旧文档随保存升级。只替换完整占位行里的名称，保留行内空白和换行符。
func normalizeBlockMarkers(content string) string {
	if !strings.Contains(content, ":::wiki-block{") {
		return content
	}
	return blockMarker.ReplaceAllStringFunc(content, func(line string) string {
		return strings.Replace(line, ":::wiki-block{", ":::secret{", 1)
	})
}

func stripBlockMarkers(content string) string {
	if !strings.Contains(content, ":::") {
		return content
	}
	return blockMarker.ReplaceAllString(content, "$cr")
}

type BlockDraft struct {
	ID         string  `json:"id" maxLength:"36"`
	Content    string  `json:"content" maxLength:"2000000"`
	Permission string  `json:"permission" enum:"hidden,password,users"`
	Password   string  `json:"password,omitempty"`
	UserIDs    []int64 `json:"userIds,omitempty" maxItems:"1000"`
}

type BlockUser struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
	Nickname string `json:"nickname"`
}

type BlockView struct {
	ID         string      `json:"id"`
	Permission string      `json:"permission"`
	Content    *string     `json:"content,omitempty"`
	Users      []BlockUser `json:"users,omitempty" gorm:"serializer:json"`
}

func blockCookieName(id string) string { return readPrefix + "blocks_" + id }

// 作者可以编辑隐藏的文档。其他人必须先能阅读手册、各级上级文档和正文。
// 在同一快照内读权限和块，防止移动文档或收紧权限后混用两个版本。
func withReadableDocument(db *gorm.DB, id int64, read func(*gorm.DB, bool, int64) error) error {
	ctx := db.Statement.Context
	return db.Transaction(func(tx *gorm.DB) error {
		if userID := auth.UserID(ctx); userID != 0 {
			var version int64
			if err := tx.Table("documents").Select("version").Where("id = ? AND user_id = ?", id, userID).Scan(&version).Error; err != nil {
				return err
			}
			if version != 0 {
				return read(tx, true, version)
			}
		}
		doc, err := loadGuardedDocument(tx, id, false)
		if err != nil {
			return err
		}
		if !doc.canRead(ctx, false) {
			return huma.Error403Forbidden("请先解锁文档和上级内容")
		}
		return read(tx, false, doc.Version)
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
}

func registerBlocks(api, member huma.API, db *gorm.DB, unlock func(context.Context, string, string, string) (*readCookie, error)) {
	type blockSearch struct {
		Query string `query:"q" maxLength:"32"`
	}
	type blockUsers struct {
		Users []BlockUser `json:"users"`
	}
	huma.Get(member, "/api/block-users", func(ctx context.Context, in *blockSearch) (*body[blockUsers], error) {
		out := &body[blockUsers]{blockUsers{Users: []BlockUser{}}}
		term := strings.ToLower(strings.TrimSpace(in.Query))
		if term == "" {
			return out, nil
		}
		err := db.WithContext(ctx).Raw(`SELECT id, username, nickname FROM users
			WHERE NOT disabled AND id <> ? AND strpos(username, ?) > 0
			ORDER BY username = ? DESC, strpos(username, ?), username LIMIT 20`,
			auth.UserID(ctx), term, term, term).Scan(&out.Body.Users).Error
		return out, httpError(err)
	})
	const path = "/api/documents/{id}/blocks"
	type blockList struct {
		Version int64       `json:"version"`
		Blocks  []BlockView `json:"blocks"`
	}
	huma.Get(api, path, func(ctx context.Context, in *itemID) (*body[blockList], error) {
		out := &body[blockList]{blockList{Blocks: []BlockView{}}}
		err := withReadableDocument(db.WithContext(ctx), in.ID, func(tx *gorm.DB, owner bool, version int64) error {
			out.Body.Version = version
			q := tx.Table("document_blocks b").Where("b.document_id = ?", in.ID).Order("b.id")
			if owner {
				return q.Select(`b.id, b.permission, b.content, (
					SELECT json_agg(json_build_object('id', u.id, 'username', u.username, 'nickname', u.nickname) ORDER BY u.username)
					FROM document_block_users a JOIN users u ON a.user_id = u.id WHERE a.block_id = b.id
				) AS users`).Find(&out.Body.Blocks).Error
			}
			var rows []struct {
				BlockView
				ViewPwd string
			}
			err := q.Select("b.id, b.permission, b.content, b.view_pwd").
				Where(`b.permission = 'password' OR (b.permission = 'users' AND EXISTS (
					SELECT FROM document_block_users a WHERE a.block_id = b.id AND a.user_id = ?))`, auth.UserID(ctx)).
				Find(&rows).Error
			if err != nil {
				return err
			}
			for _, row := range rows {
				if row.Permission == "password" && (row.ViewPwd == "" || !hasReadCookie(ctx, blockCookieName(row.ID), row.ViewPwd)) {
					row.Content = nil
				}
				out.Body.Blocks = append(out.Body.Blocks, row.BlockView)
			}
			return nil
		})
		return out, httpError(err)
	})
	type unlockBlock struct {
		ID      int64  `path:"id" minimum:"1"`
		BlockID string `path:"blockId"`
		Body    UnlockInput
	}
	huma.Post(api, path+"/{blockId}/unlock", func(ctx context.Context, in *unlockBlock) (*readCookie, error) {
		if !validBlockID.MatchString(in.BlockID) {
			return nil, huma.Error404NotFound("加密块不存在")
		}
		var hash string
		err := withReadableDocument(db.WithContext(ctx), in.ID, func(tx *gorm.DB, _ bool, _ int64) error {
			return tx.Table("document_blocks").Select("view_pwd").
				Where("id = ? AND document_id = ? AND permission = 'password'", in.BlockID, in.ID).Scan(&hash).Error
		})
		if err != nil {
			return nil, httpError(err)
		}
		return unlock(ctx, blockCookieName(in.BlockID), hash, in.Body.Password)
	})
}

// 只允许一对一的占位符和块。正文的 ID 只负责排版，不是访问凭据。
func validateBlocks(d EditDocument) error {
	if len(d.Blocks) == 0 && !strings.Contains(d.Content, ":::") {
		return nil
	}
	ids := make(map[string]bool)
	for _, match := range blockMarker.FindAllStringSubmatch(d.Content, -1) {
		if ids[match[1]] {
			return huma.Error422UnprocessableEntity("加密块不能重复引用")
		}
		ids[match[1]] = true
	}
	for _, b := range d.Blocks {
		if !ids[b.ID] {
			return huma.Error422UnprocessableEntity("加密块与正文不匹配，请检查占位符")
		}
		delete(ids, b.ID)
		if containsNUL(b.Content) || blockMarker.MatchString(b.Content) {
			return huma.Error422UnprocessableEntity("加密块中不能包含空字符或嵌套的加密块")
		}
		if b.Permission == "users" {
			slices.Sort(b.UserIDs)
			if len(b.UserIDs) == 0 || b.UserIDs[0] <= 0 || len(slices.Compact(b.UserIDs)) != len(b.UserIDs) {
				return huma.Error422UnprocessableEntity("请选择有效的用户")
			}
		} else if len(b.UserIDs) > 0 {
			return huma.Error422UnprocessableEntity("只有指定用户可见的加密块才能设置用户")
		}
		if b.Permission != "password" && b.Password != "" {
			return huma.Error422UnprocessableEntity("只有密码可见的加密块才能设置密码")
		}
	}
	if len(ids) != 0 {
		return huma.Error422UnprocessableEntity("正文中有未保存的加密块，请检查占位符")
	}
	return nil
}

// 调用方已按作者和版本锁定父文档。仅修改发生变化的块，保留未改动的密码和凭据。
func syncBlocks(tx *gorm.DB, documentID int64, blocks []BlockDraft) (bool, error) {
	type storedBlock struct {
		ID, Content, Permission, ViewPwd string
		UserIDs                          []int64 `gorm:"serializer:json"`
	}
	var rows []storedBlock
	if err := tx.Raw(`SELECT b.id, b.content, b.permission, b.view_pwd,
		(SELECT json_agg(user_id ORDER BY user_id) FROM document_block_users WHERE block_id = b.id) AS user_ids
		FROM document_blocks b WHERE b.document_id = ?`, documentID).Scan(&rows).Error; err != nil {
		return false, err
	}
	previous := make(map[string]storedBlock, len(rows))
	for _, row := range rows {
		previous[row.ID] = row
	}
	changed := false
	for _, b := range blocks {
		old := previous[b.ID]
		delete(previous, b.ID)
		var hash string
		if b.Permission == "password" {
			if b.Password == "" {
				if old.ViewPwd == "" {
					return false, huma.Error422UnprocessableEntity("请设置加密块访问密码")
				}
				hash = old.ViewPwd
			} else {
				var err error
				hash, err = hashReadPassword(b.Password)
				if err != nil {
					return false, err
				}
			}
		}
		sameUsers := slices.Equal(b.UserIDs, old.UserIDs)
		if sameUsers && b.Content == old.Content && b.Permission == old.Permission && hash == old.ViewPwd {
			continue
		}
		changed = true
		result := tx.Exec(`INSERT INTO document_blocks (id, document_id, content, permission, view_pwd)
			VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
				content = excluded.content, permission = excluded.permission, view_pwd = excluded.view_pwd
			WHERE document_blocks.document_id = excluded.document_id`, b.ID, documentID, b.Content, b.Permission, hash)
		if result.Error != nil {
			return false, result.Error
		}
		if result.RowsAffected == 0 {
			return false, huma.Error409Conflict("加密块已属于其他文档，请重新插入")
		}
		if sameUsers {
			continue
		}
		if err := tx.Exec("DELETE FROM document_block_users WHERE block_id = ?", b.ID).Error; err != nil {
			return false, err
		}
		if len(b.UserIDs) != 0 {
			grants := tx.Exec(`INSERT INTO document_block_users (block_id, user_id)
				SELECT ?, id FROM users WHERE id IN ? AND id <> ? AND (NOT disabled OR id IN ?)`,
				b.ID, b.UserIDs, auth.UserID(tx.Statement.Context), old.UserIDs)
			if grants.Error != nil {
				return false, grants.Error
			}
			if grants.RowsAffected != int64(len(b.UserIDs)) {
				return false, huma.Error422UnprocessableEntity("所选用户不存在或已停用，请重新选择")
			}
		}
	}
	if len(previous) > 0 {
		return true, tx.Exec("DELETE FROM document_blocks WHERE document_id = ? AND id IN ?",
			documentID, slices.Collect(maps.Keys(previous))).Error
	}
	return changed, nil
}
