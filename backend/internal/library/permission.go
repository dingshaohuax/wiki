package library

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

const ownedBook = "book_id IN (SELECT id FROM books WHERE user_id = ?)"

// 库里的 visible 表示允许匿名直接阅读，接口里的 visible 表示目录可见（含密码访问）。
const listed = `(visible OR view_pwd <> '')`
const accessFields = listed + ` AS visible, view_pwd <> '' AS password_protected`

// 从本文沿未隐藏的节点向上查，必须能走到根。UNION 使异常循环也会终止。
const ancestors = `WITH RECURSIVE ancestors(id, parent_id, view_pwd) AS (
	SELECT documents.id, documents.parent_id, documents.view_pwd
	WHERE documents.visible OR documents.view_pwd <> ''
	UNION
	SELECT d.id, d.parent_id, d.view_pwd FROM documents d
	JOIN ancestors a ON d.id = a.parent_id WHERE d.visible OR d.view_pwd <> ''
) `

// 目录只过滤隐藏项。公开摘要、HTML 快照和评论还要排除整条路径上的密码。
const visibleDocument = `(documents.visible OR documents.view_pwd <> '') AND (documents.parent_id IS NULL OR EXISTS (
	` + ancestors + `SELECT 1 FROM ancestors WHERE parent_id IS NULL
))`
const publicDocument = `documents.visible AND documents.view_pwd = '' AND (documents.parent_id IS NULL OR (
	` + ancestors + `SELECT bool_or(parent_id IS NULL) AND bool_and(view_pwd = '') FROM ancestors
))`

func ownsDocument(db *gorm.DB, userID, id int64) (bool, error) {
	var owned bool
	err := db.Raw("SELECT EXISTS (SELECT FROM documents WHERE id = ? AND user_id = ?)", id, userID).Scan(&owned).Error
	return owned, err
}

type guardedDocument struct {
	UserID int64 `json:"-"`
	Document
	BookHash  string           `json:"-"`
	Passwords map[int64]string `gorm:"serializer:json" json:"-"`
	Parents   map[int64]int64  `gorm:"serializer:json" json:"-"`
}

// 正文、附件引用或分享目录与各级密码在同一个数据库快照内核对，防止移动章节时沿用旧权限。
func guardedDocumentQuery(db *gorm.DB, id int64, fields string) *gorm.DB {
	return db.Model(&Document{}).Select(fields+", documents.user_id, b.book_hash, chain.passwords").
		Joins("LEFT JOIN (SELECT id AS bid, view_pwd AS book_hash, path FROM books WHERE "+listed+") b ON b.bid = documents.book_id").
		Where("(documents.book_id IS NULL OR b.bid IS NOT NULL)").
		Joins(`JOIN LATERAL (`+ancestors+`
			SELECT json_object_agg(id, view_pwd) FILTER (WHERE view_pwd <> '') AS passwords,
				json_object_agg(id, parent_id) FILTER (WHERE parent_id IS NOT NULL) AS parents
			FROM ancestors HAVING bool_or(parent_id IS NULL)
		) chain ON true`).
		Where("documents.id = ?", id)
}

const guardedContent = summaryFields + ", content, chain.parents"

func loadGuardedDocument(db *gorm.DB, id int64, content bool) (guardedDocument, error) {
	var doc guardedDocument
	fields := "id, book_id, version"
	if content {
		fields = guardedContent
	}
	err := guardedDocumentQuery(db, id, fields).Take(&doc).Error
	return doc, err
}

// 作者可读自己的隐藏稿件。只读手册仍限制目录范围，访客要逐级解锁。
func readableDocument(db *gorm.DB, id int64, readOnly, content bool) (guardedDocument, error) {
	ctx := db.Statement.Context
	if userID := auth.UserID(ctx); userID != 0 {
		own := db.Model(&Document{}).Where("user_id = ?", userID)
		if readOnly {
			own = own.Where(visibleDocument)
		}
		fields := "id, user_id"
		if content {
			fields = summaryFields + ", content, user_id"
		}
		var doc guardedDocument
		err := own.Select(fields).Where("id = ?", id).Take(&doc).Error
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return doc, err
		}
	}
	doc, err := loadGuardedDocument(db, id, content)
	if err == nil && !doc.canRead(ctx, false) {
		return guardedDocument{}, huma.Error403Forbidden("请输入访问密码")
	}
	return doc, err
}

func loadArticle(db *gorm.DB, id, root int64) (ArticleView, error) {
	if root == 0 {
		root = id
	}
	ctx := db.Statement.Context
	if userID := auth.UserID(ctx); userID != 0 && root == id {
		var own struct {
			Document
			CategoryName string
		}
		err := db.Model(&Document{}).Select(summaryFields+", content, (SELECT name FROM categories WHERE id = documents.category_id) AS category_name").
			Where("id = ? AND user_id = ? AND book_id IS NULL", id, userID).Take(&own).Error
		if err == nil {
			err = assembleBlocks(db, &own.Document, true)
			return ArticleView{Article: &own.Document, Username: auth.Username(ctx), CategoryName: own.CategoryName,
				CanEdit: true, Public: own.Visible && !own.PasswordProtected}, err
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return ArticleView{}, err
		}
	}
	var row struct {
		Doc  guardedDocument   `gorm:"embedded"`
		Book ArticleBook       `gorm:"embedded"`
		Menu []ArticleMenuItem `gorm:"serializer:json"`
	}
	// 分享根沿用正文的逐级解锁规则，向下遇到隐藏或独立密码即停止。
	// 当前文档必须在这棵子树内，否则连解锁提示也不返回。
	err := guardedDocumentQuery(db, id, guardedContent+`, nav.menu, b.path,
		CASE WHEN documents.slug IS NOT NULL THEN (SELECT username FROM users WHERE id = documents.user_id) END AS username`).
		Joins(`JOIN LATERAL (
			WITH RECURSIVE tree(id, parent_id, title, position) AS (
				SELECT r.id, NULL::bigint, r.title, r.position FROM documents r
				WHERE r.id = ? AND (r.id = documents.id OR r.book_id = documents.book_id)
				UNION
				SELECT d.id, d.parent_id, d.title, d.position FROM documents d
				JOIN tree t ON d.parent_id = t.id
				WHERE d.book_id = documents.book_id AND d.visible AND d.view_pwd = ''
			)
			SELECT json_agg(json_build_object('id', id, 'title', title, 'parentId', parent_id)
				ORDER BY parent_id NULLS FIRST, position, id) AS menu
			FROM tree HAVING bool_or(id = documents.id)
		) nav ON true`, root).Take(&row).Error
	if err != nil {
		return ArticleView{}, err
	}
	doc := &row.Doc
	if lock := doc.readLock(db.Statement.Context, false); lock != nil {
		return ArticleView{Locked: lock}, nil
	}
	view := ArticleView{Article: &doc.Document, Public: doc.BookHash == "" && len(doc.Passwords) == 0}
	// 仅在当前章节有自定义 Slug 时返回拼接分享链接所需的手册信息。
	if doc.BookID != 0 && doc.Slug != nil {
		view.Book = &row.Book
	}
	if len(row.Menu) > 1 {
		view.Menu = row.Menu
	}
	return view, assembleBlocks(db, view.Article, doc.UserID == auth.UserID(ctx))
}

func (d guardedDocument) canRead(ctx context.Context, unlocking bool) bool {
	return d.readLock(ctx, unlocking) == nil
}

type ReadLock struct {
	Scope string `json:"scope" enum:"book,document"`
	ID    int64  `json:"id"`
}

func (d guardedDocument) readLock(ctx context.Context, unlocking bool) *ReadLock {
	if d.UserID != 0 && d.UserID == auth.UserID(ctx) {
		return nil
	}
	if !canRead(ctx, "books", d.BookID, d.BookHash) {
		return &ReadLock{"book", d.BookID}
	}
	for id, hash := range d.Passwords {
		if (unlocking && id == d.ID) || canRead(ctx, "documents", id, hash) {
			continue
		}
		// 正文请求沿任一未解锁项向上找到最外层密码。附件和解锁请求只需判断是否受限。
		for parent := d.Parents[id]; parent != 0; parent = d.Parents[parent] {
			if !canRead(ctx, "documents", parent, d.Passwords[parent]) {
				id = parent
			}
		}
		return &ReadLock{"document", id}
	}
	return nil
}

const readTTL = 24 * time.Hour
const readPrefix = "wiki_view_token_"

type readerKey struct{}
type reader struct {
	cookies map[string]string
	address string
}

func withReader(ctx huma.Context, next func(huma.Context)) {
	host, _, _ := net.SplitHostPort(ctx.RemoteAddr())
	// 仅在反向代理覆盖来源头且应用端口不对外开放时启用。
	if os.Getenv("WIKI_TRUST_PROXY") == "true" {
		if ip := net.ParseIP(ctx.Header("X-Real-IP")); ip != nil {
			host = ip.String()
		}
	}
	r := reader{address: host, cookies: make(map[string]string)}
	for _, cookie := range huma.ReadCookies(ctx) {
		if strings.HasPrefix(cookie.Name, readPrefix) {
			r.cookies[cookie.Name] = cookie.Value
		}
	}
	next(huma.WithValue(ctx, readerKey{}, r))
}

func readCookieName(scope string, id int64) string {
	return readPrefix + scope + "_" + strconv.FormatInt(id, 10)
}

// 每次设置密码都会生成新盐。旧签名随哈希变化失效，Cookie 不携带密码或哈希。
func signature(ctx context.Context, hash, name, expires string) string {
	mac := hmac.New(sha256.New, []byte(hash))
	// 共用浏览器切换账号时，不沿用上一个账号解锁的内容。
	if userID := auth.UserID(ctx); userID != 0 {
		name += "." + strconv.FormatInt(userID, 10)
	}
	mac.Write([]byte(name + "." + expires))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func canRead(ctx context.Context, scope string, id int64, hash string) bool {
	return hash == "" || hasReadCookie(ctx, readCookieName(scope, id), hash)
}

func hasReadCookie(ctx context.Context, name, hash string) bool {
	r, _ := ctx.Value(readerKey{}).(reader)
	expires, sig, _ := strings.Cut(r.cookies[name], ".")
	until, err := strconv.ParseInt(expires, 10, 64)
	return err == nil && until > time.Now().Unix() && hmac.Equal([]byte(sig), []byte(signature(ctx, hash, name, expires)))
}

type PermissionInput struct {
	Permission       string `json:"permission" enum:"public,password,hidden"`
	Password         string `json:"password,omitempty"`
	ExpectedBookID   *int64 `json:"expectedBookId,omitempty" minimum:"0"`
	ExpectedParentID *int64 `json:"expectedParentId,omitempty" minimum:"0"`
}

func setPermission(db *gorm.DB, table string, id int64, input PermissionInput) (*body[Access], error) {
	var out body[Access]
	filter := gorm.Expr("id = ? AND user_id = ?", id, auth.UserID(db.Statement.Context))
	// 旧窗口中显示的手册或上级限制可能已失效。检查与修改在同一条 SQL 内完成。
	guard := table == "documents" && input.ExpectedBookID != nil
	if guard {
		filter = gorm.Expr("? AND coalesce(book_id, 0) = ?", filter, *input.ExpectedBookID)
		if input.ExpectedParentID != nil {
			filter = gorm.Expr("? AND coalesce(parent_id, 0) = ?", filter, *input.ExpectedParentID)
		}
	}
	changed := func() error {
		return huma.Error409Conflict("文档已移动或删除，请刷新后重新确认权限")
	}
	if input.Permission == "password" && input.Password == "" {
		// 留空只允许保留已有密码，不能将无密码的文档意外设为公开。
		err := db.Table(table).Select(accessFields).Where(filter).Take(&out.Body).Error
		if guard && errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, changed()
		}
		if err != nil {
			return nil, httpError(err)
		}
		if !out.Body.PasswordProtected {
			return nil, huma.Error422UnprocessableEntity("请设置访问密码")
		}
		return &out, nil
	}
	var hash string
	if input.Permission == "password" {
		var err error
		hash, err = hashReadPassword(input.Password)
		if err != nil {
			return nil, httpError(err)
		}
	}
	result := db.Raw("UPDATE "+table+" SET visible = ?, view_pwd = ? WHERE ? RETURNING "+accessFields,
		input.Permission == "public", hash, filter).Scan(&out.Body)
	if guard && result.Error == nil && result.RowsAffected == 0 {
		return nil, changed()
	}
	return &out, affected(result)
}

func hashReadPassword(password string) (string, error) {
	if strings.TrimSpace(password) == "" || len(password) > 72 {
		return "", huma.Error422UnprocessableEntity("密码不能全为空白，且不能超过 72 个字节")
	}
	encoded, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(encoded), err
}

type UnlockInput struct {
	Password string `json:"password"`
}
type readCookie struct {
	Cookie http.Cookie `header:"Set-Cookie"`
}

func registerPermissions(api, member huma.API, db *gorm.DB) {
	secure := os.Getenv("COOKIE_SECURE") == "true"
	var mu sync.Mutex
	attempts := map[string]int{}
	reset := time.Now().Add(time.Minute)
	unlock := func(ctx context.Context, name, hash, password string) (*readCookie, error) {
		if hash == "" {
			return nil, huma.Error404NotFound("未设置密码")
		}
		r, _ := ctx.Value(readerKey{}).(reader)
		key := r.address + "/" + name
		mu.Lock()
		if time.Now().After(reset) {
			clear(attempts)
			reset = time.Now().Add(time.Minute)
		}
		attempts[key]++
		count := attempts[key]
		mu.Unlock()
		if count > 10 {
			return nil, huma.Error429TooManyRequests("尝试过于频繁，请稍后再试")
		}
		if len(password) > 72 || bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) != nil {
			return nil, huma.Error403Forbidden("访问密码不正确")
		}
		mu.Lock()
		delete(attempts, key)
		mu.Unlock()
		expires := strconv.FormatInt(time.Now().Add(readTTL).Unix(), 10)
		return &readCookie{Cookie: http.Cookie{
			Name: name, Value: expires + "." + signature(ctx, hash, name, expires),
			MaxAge: int(readTTL.Seconds()), Path: "/api/", HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode,
		}}, nil
	}
	registerBlocks(api, member, db, unlock)
	for _, scope := range []string{"books", "documents"} {
		path := "/api/" + scope + "/{id}"
		huma.Put(member, path+"/permission", func(ctx context.Context, in *update[PermissionInput]) (*body[Access], error) {
			return setPermission(db.WithContext(ctx), scope, in.ID, in.Body)
		})
		huma.Post(api, path+"/unlock", func(ctx context.Context, in *update[UnlockInput]) (*readCookie, error) {
			q := db.WithContext(ctx)
			var hash string
			if scope == "books" {
				result := q.Model(&Book{}).Select("view_pwd").Where("id = ? AND "+listed, in.ID).Scan(&hash)
				if err := affected(result); err != nil {
					return nil, err
				}
			} else {
				doc, err := loadGuardedDocument(q, in.ID, false)
				if err != nil {
					return nil, httpError(err)
				}
				if !doc.canRead(ctx, true) {
					return nil, huma.Error403Forbidden("请先解锁手册和上级文档")
				}
				hash = doc.Passwords[in.ID]
			}
			return unlock(ctx, readCookieName(scope, in.ID), hash, in.Body.Password)
		})
	}
}
