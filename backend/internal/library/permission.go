package library

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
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

// 库里的 visible 表示允许匿名直接阅读，接口里的 visible 表示目录可见（含密码访问）。
const listed = `(visible OR view_pwd <> '')`
const accessFields = listed + ` AS visible, view_pwd <> '' AS password_protected`

// 从本文沿未隐藏的节点向上查，必须能走到根。UNION 使异常循环也会终止。
const ancestors = `WITH RECURSIVE ancestors(id, parent_id, view_pwd) AS (
	SELECT wiki_documents.id, wiki_documents.parent_id, wiki_documents.view_pwd
	WHERE wiki_documents.visible OR wiki_documents.view_pwd <> ''
	UNION
	SELECT d.id, d.parent_id, d.view_pwd FROM wiki_documents d
	JOIN ancestors a ON d.id = a.parent_id WHERE d.visible OR d.view_pwd <> ''
) `

// 目录只过滤隐藏项。公开摘要、HTML 快照和评论还要排除整条路径上的密码。
const visibleDocument = `(wiki_documents.visible OR wiki_documents.view_pwd <> '') AND (wiki_documents.parent_id IS NULL OR EXISTS (
	` + ancestors + `SELECT 1 FROM ancestors WHERE parent_id IS NULL
))`
const publicDocument = `wiki_documents.visible AND wiki_documents.view_pwd = '' AND (wiki_documents.parent_id IS NULL OR (
	` + ancestors + `SELECT bool_or(parent_id IS NULL) AND bool_and(view_pwd = '') FROM ancestors
))`

type guardedDocument struct {
	Document
	BookHash  string           `json:"-"`
	Passwords map[int64]string `gorm:"serializer:json" json:"-"`
	Parents   map[int64]int64  `gorm:"serializer:json" json:"-"`
}

// 正文或附件引用与各级密码在同一个数据库快照内核对，防止移动章节时沿用旧权限。
func loadGuardedDocument(db *gorm.DB, id int64, content bool) (guardedDocument, error) {
	var doc guardedDocument
	fields := "id, book_id"
	if content {
		fields = summaryFields + ", content, chain.parents"
	}
	err := db.Model(&Document{}).Select(fields+", b.book_hash, chain.passwords").
		Joins("JOIN (SELECT id AS bid, view_pwd AS book_hash FROM wiki_books WHERE "+listed+") b ON b.bid = wiki_documents.book_id").
		Joins(`JOIN LATERAL (`+ancestors+`
			SELECT json_object_agg(id, view_pwd) FILTER (WHERE view_pwd <> '') AS passwords,
				json_object_agg(id, parent_id) FILTER (WHERE parent_id IS NOT NULL) AS parents
			FROM ancestors HAVING bool_or(parent_id IS NULL)
		) chain ON true`).
		Where("wiki_documents.id = ?", id).Take(&doc).Error
	return doc, err
}

func (d guardedDocument) canRead(ctx context.Context, unlocking bool) bool {
	return d.readLock(ctx, unlocking) == nil
}

type ReadLock struct {
	Scope string `json:"scope" enum:"book,document"`
	ID    int64  `json:"id"`
}

func (d guardedDocument) readLock(ctx context.Context, unlocking bool) *ReadLock {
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
	// 仅在由反向代理覆盖来源头、容器不对外开放时启用。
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
func signature(hash, name, expires string) string {
	mac := hmac.New(sha256.New, []byte(hash))
	mac.Write([]byte(name + "." + expires))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func canRead(ctx context.Context, scope string, id int64, hash string) bool {
	if hash == "" || auth.IsAdmin(ctx) {
		return true
	}
	r, _ := ctx.Value(readerKey{}).(reader)
	name := readCookieName(scope, id)
	expires, sig, _ := strings.Cut(r.cookies[name], ".")
	until, err := strconv.ParseInt(expires, 10, 64)
	return err == nil && until > time.Now().Unix() && hmac.Equal([]byte(sig), []byte(signature(hash, name, expires)))
}

type PermissionInput struct {
	Permission string `json:"permission" enum:"public,password,hidden"`
	Password   string `json:"password,omitempty"`
}

func setPermission(db *gorm.DB, table string, id int64, input PermissionInput) (*body[Access], error) {
	var out body[Access]
	if input.Permission == "password" && input.Password == "" {
		// 留空只允许保留已有密码，不能将无密码的文档意外设为公开。
		err := db.Table(table).Select(accessFields).Where("id = ?", id).Take(&out.Body).Error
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
		if strings.TrimSpace(input.Password) == "" || len(input.Password) > 72 {
			return nil, huma.Error422UnprocessableEntity("密码不能全为空白，且不能超过 72 个字节")
		}
		encoded, err := bcrypt.GenerateFromPassword([]byte(input.Password), bcrypt.DefaultCost)
		if err != nil {
			return nil, httpError(err)
		}
		hash = string(encoded)
	}
	result := db.Raw("UPDATE "+table+" SET visible = ?, view_pwd = ? WHERE id = ? RETURNING "+accessFields,
		input.Permission == "public", hash, id).Scan(&out.Body)
	return &out, affected(result)
}

type UnlockInput struct {
	Password string `json:"password"`
}
type readCookie struct {
	Cookie http.Cookie `header:"Set-Cookie"`
}

func registerPermissions(api, admin huma.API, db *gorm.DB) {
	secure := os.Getenv("COOKIE_SECURE") == "true"
	var mu sync.Mutex
	attempts := map[string]int{}
	reset := time.Now().Add(time.Minute)
	for _, scope := range []string{"books", "documents"} {
		path := "/api/" + scope + "/{id}"
		huma.Put(admin, path+"/permission", func(ctx context.Context, in *update[PermissionInput]) (*body[Access], error) {
			return setPermission(db.WithContext(ctx), "wiki_"+scope, in.ID, in.Body)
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
			if hash == "" {
				return nil, huma.Error404NotFound("未设置密码")
			}
			name := readCookieName(scope, in.ID)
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
			if len(in.Body.Password) > 72 || bcrypt.CompareHashAndPassword([]byte(hash), []byte(in.Body.Password)) != nil {
				return nil, huma.Error403Forbidden("访问密码不正确")
			}
			mu.Lock()
			delete(attempts, key)
			mu.Unlock()
			expires := strconv.FormatInt(time.Now().Add(readTTL).Unix(), 10)
			return &readCookie{Cookie: http.Cookie{
				Name: name, Value: expires + "." + signature(hash, name, expires),
				MaxAge: int(readTTL.Seconds()), Path: "/api/", HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode,
			}}, nil
		})
	}
}
