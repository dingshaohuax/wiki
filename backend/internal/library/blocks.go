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

var blockMarker = regexp.MustCompile(`(?m)^[ \t]*:::secret\{(` + blockUUID + `)\}[ \t]*(?P<cr>\r?)$`)
var validBlockID = regexp.MustCompile("^" + blockUUID + "$")

func (doc Document) HasBlockReferences() bool {
	return strings.Contains(doc.Content, ":::secret{") && blockMarker.MatchString(doc.Content)
}

func stripBlockMarkers(content string) string {
	if !strings.Contains(content, ":::secret{") {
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
	Locked     bool        `json:"locked,omitempty" gorm:"-"`
	Users      []BlockUser `json:"users,omitempty" gorm:"serializer:json"`
}

func blockCookieName(id string) string { return readPrefix + "blocks_" + id }

// 正文、访问权限、块和用户名单必须来自同一版本，不能在两次查询之间被编辑或移动。
func readSnapshot(db *gorm.DB, read func(*gorm.DB) error) error {
	return db.Transaction(read, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
}

var innerFence = regexp.MustCompile(`(?m)^[ \t]*(:{3,})`)

// 外层围栏比正文里的冒号围栏更宽，防止正文提前结束。空块也保留一行正文。
func blockContainer(id, content, newline string) string {
	width := 3
	for _, match := range innerFence.FindAllStringSubmatchIndex(content, -1) {
		width = max(width, match[3]-match[2]+1)
	}
	fence := strings.Repeat(":", width)
	return fence + `secret{id="` + id + `"}` + newline + content + newline + fence
}

// 只替换独占一行的内部引用，保留普通文字和换行。相邻列表或引用会吞掉容器，
// 因此在紧邻非空行时补空行。创建副本时也使用相同的间隔，只省略容器本身。
func replaceBlockMarkers(content string, render func(id, newline string) (string, bool)) string {
	if !strings.Contains(content, ":::secret{") {
		return content
	}
	matches := blockMarker.FindAllStringSubmatchIndex(content, -1)
	if len(matches) == 0 {
		return content
	}
	var out strings.Builder
	end := 0
	for i, m := range matches {
		start, next := m[0], m[1]
		// 匹配包含 CRLF 中的 CR，但行尾换行不属于容器。
		endOfMarker := m[4]
		newline := "\n"
		if next > endOfMarker || (next == len(content) && strings.HasSuffix(content[:start], "\r\n")) {
			newline = "\r\n"
		}
		out.WriteString(content[end:start])
		end = endOfMarker
		block, visible := render(content[m[2]:m[3]], newline)
		previous := strings.TrimSuffix(content[:start], "\n")
		separated := strings.TrimSpace(previous[strings.LastIndexByte(previous, '\n')+1:]) == ""
		if !visible {
			// 去掉隐藏块所在行和多余的分隔空行，避免在读者视图留下空段落。
			if separated && next < len(content) {
				end = next + 1
				if strings.HasPrefix(content[end:], "\r\n") {
					end += 2
				} else if strings.HasPrefix(content[end:], "\n") {
					end++
				}
			}
			continue
		}
		if !separated {
			out.WriteString(newline)
		}
		out.WriteString(block)
		// 下一行若也是引用，由它负责补空行。
		if next < len(content) && (i+1 == len(matches) || matches[i+1][0] != next+1) {
			line, _, _ := strings.Cut(content[next+1:], "\n")
			if strings.TrimSpace(line) != "" {
				out.WriteString(newline)
			}
		}
	}
	out.WriteString(content[end:])
	return out.String()
}

func duplicateContent(content string) string {
	return replaceBlockMarkers(content, func(_, _ string) (string, bool) { return "", true })
}

// 只有读取接口组装完整 Markdown。返回的元数据只描述正文中实际出现的块，
// 不重复返回正文、密码或哈希，也不向读者公开授权名单。
func assembleBlocks(tx *gorm.DB, doc *Document, owner bool) error {
	if !doc.HasBlockReferences() {
		return nil
	}
	ctx := tx.Statement.Context
	type storedBlock struct {
		BlockView
		Content string
		ViewPwd string
	}
	var rows []storedBlock
	q := tx.Table("document_blocks b").Where("b.document_id = ?", doc.ID)
	if owner {
		q = q.Select(`b.id, b.permission, b.content, (
			SELECT json_agg(json_build_object('id', u.id, 'username', u.username, 'nickname', u.nickname) ORDER BY u.username)
			FROM document_block_users a JOIN users u ON a.user_id = u.id WHERE a.block_id = b.id
		) AS users`)
	} else {
		q = q.Select("b.id, b.permission, b.content, b.view_pwd").
			Where(`b.permission = 'password' OR (b.permission = 'users' AND EXISTS (
				SELECT FROM document_block_users a WHERE a.block_id = b.id AND a.user_id = ?))`, auth.UserID(ctx))
	}
	if err := q.Find(&rows).Error; err != nil {
		return err
	}
	allowed := make(map[string]storedBlock, len(rows))
	for _, row := range rows {
		if !owner && row.Permission == "password" && (row.ViewPwd == "" || !hasReadCookie(ctx, blockCookieName(row.ID), row.ViewPwd)) {
			row.Locked = true
			row.Content = ""
		}
		allowed[row.ID] = row
	}
	doc.Content = replaceBlockMarkers(doc.Content, func(id, newline string) (string, bool) {
		row, ok := allowed[id]
		if !ok {
			return "", false
		}
		doc.Blocks = append(doc.Blocks, row.BlockView)
		return blockContainer(id, row.Content, newline), true
	})
	return nil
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
		err := readSnapshot(db.WithContext(ctx), func(tx *gorm.DB) error {
			if _, err := readableDocument(tx, in.ID, false, false); err != nil {
				return err
			}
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
	if len(d.Blocks) == 0 && !strings.Contains(d.Content, ":::secret{") {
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
	if len(blocks) == 0 {
		result := tx.Exec("DELETE FROM document_blocks WHERE document_id = ?", documentID)
		return result.RowsAffected > 0, result.Error
	}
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
