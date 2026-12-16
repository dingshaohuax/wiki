package library

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"gorm.io/gorm"
)

const (
	assetPrefix   = "/api/assets/"
	categoryCover = "category-cover"
	bookCover     = "book-cover"
)

func isCover(scope string) bool { return scope == categoryCover || scope == bookCover }

// 同一对象只存一份。各文档引用自己的链接，封面在创建手册之前还没有 ID，
// 给每次选用分配独立地址，防止另一份公开手册继续使用同图时旧地址也能访问。
func assetLink(scope, name string) string {
	if isCover(scope) {
		name = rand.Text() + "." + name
	}
	return assetPrefix + scope + "/" + dogecloud.EscapeName(name)
}

// ref 是 Go 路由已解码的一个路径段。仅在读取之前保存的引用时兼容旧格式。
func objectName(scope, ref string) (string, bool) {
	if isCover(scope) {
		id, name, ok := strings.Cut(ref, ".")
		if !ok || id == "" || strings.Trim(id, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") != "" {
			return "", false
		}
		ref = name
	}
	if dogecloud.ValidObjectName(ref) {
		return ref, true
	}
	if len(ref) > base64.RawURLEncoding.EncodedLen(dogecloud.MaxObjectNameBytes) || strings.ContainsAny(ref, "\r\n") {
		return "", false
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(ref)
	name := string(raw)
	return name, err == nil && dogecloud.ValidObjectName(name)
}

func validCover(cover, scope string) bool {
	if ref, ok := strings.CutPrefix(cover, assetPrefix+scope+"/"); ok {
		decoded, err := url.PathUnescape(ref)
		if err != nil || dogecloud.EscapeName(decoded) != ref {
			return false
		}
		_, valid := objectName(scope, decoded)
		return valid
	}
	return validExternalURL(cover)
}

func assetUnavailable() error {
	return huma.Error503ServiceUnavailable("文件服务未配置，请检查多吉云存储、加速域名和 CDN 鉴权密钥")
}

func registerAssets(api, admin huma.API, db *gorm.DB, storage *dogecloud.Client) {
	type lookupAsset struct {
		Target string `path:"target"`
		Hash   string `query:"hash" required:"true" maxLength:"22"`
	}
	type uploadAsset struct {
		Target      string `path:"target"`
		Filename    string `query:"filename" required:"true" maxLength:"255"`
		SourceHash  string `query:"sourceHash" maxLength:"22"`
		ContentType string `header:"Content-Type"`
		RawBody     []byte
	}
	type assetResult struct {
		CacheControl string `header:"Cache-Control"`
		Body         struct {
			dogecloud.Asset
			URL string `json:"url,omitempty"`
		}
	}
	result := func(ctx context.Context, scope string, asset dogecloud.Asset) (*assetResult, error) {
		if isCover(scope) && asset.Reused {
			// 普通附件允许任何格式。预查或提交时复用的封面都要校验实际存储的图片。
			if asset.Size > dogecloud.MaxCoverSize {
				return nil, huma.Error413RequestEntityTooLarge("封面图片不能超过 5 MiB")
			}
			data, err := storage.ReadCover(ctx, asset.Name)
			if err != nil {
				return nil, err
			}
			if err := validateCoverImage(data); err != nil {
				return nil, err
			}
			asset.ContentType = http.DetectContentType(data)
		}
		out := &assetResult{CacheControl: "no-store"}
		out.Body.Asset = asset
		if asset.Name != "" {
			out.Body.URL = assetLink(scope, asset.Name)
		}
		return out, nil
	}
	for _, covers := range []bool{false, true} {
		route, limit := "/api/documents/{target}/assets", dogecloud.MaxSize
		if covers {
			route, limit = assetPrefix+"{target}", dogecloud.MaxCoverSize
		}
		scopeFor := func(ctx context.Context, target string) (string, error) {
			if storage == nil {
				return "", assetUnavailable()
			}
			if covers {
				if !isCover(target) {
					return "", huma.Error422UnprocessableEntity("无效的封面类型")
				}
				return target, nil
			}
			id, err := strconv.ParseInt(target, 10, 64)
			if err != nil || id < 1 {
				return "", huma.Error422UnprocessableEntity("文档编号无效")
			}
			err = db.WithContext(ctx).Select("id").Take(&Document{}, id).Error
			return "doc-" + strconv.FormatInt(id, 10), httpError(err)
		}
		huma.Get(admin, route, func(ctx context.Context, in *lookupAsset) (*assetResult, error) {
			scope, err := scopeFor(ctx, in.Target)
			if err != nil {
				return nil, err
			}
			asset, err := storage.Find(ctx, in.Hash)
			if err != nil {
				return nil, err
			}
			return result(ctx, scope, asset)
		})
		huma.Post(admin, route, func(ctx context.Context, in *uploadAsset) (*assetResult, error) {
			scope, err := scopeFor(ctx, in.Target)
			if err != nil {
				return nil, err
			}
			if covers {
				if err := validateCoverImage(in.RawBody); err != nil {
					return nil, err
				}
				in.ContentType = http.DetectContentType(in.RawBody)
			}
			asset, err := storage.Upload(ctx, in.Filename, in.ContentType, in.SourceHash, in.RawBody)
			if err != nil {
				return nil, err
			}
			return result(ctx, scope, asset)
		}, created, func(op *huma.Operation) {
			// Huma 读到 MaxBodyBytes 即返回 413，允许恰好达到上限。
			op.MaxBodyBytes = int64(limit + 1)
			op.BodyReadTimeout = time.Minute
		})
	}

	type readAsset struct {
		Scope string `path:"scope"`
		Ref   string `path:"ref"`
	}
	type redirect struct {
		Location       string `header:"Location"`
		CacheControl   string `header:"Cache-Control"`
		ReferrerPolicy string `header:"Referrer-Policy"`
	}
	huma.Get(api, assetPrefix+"{scope}/{ref}", func(ctx context.Context, in *readAsset) (*redirect, error) {
		name, valid := objectName(in.Scope, in.Ref)
		if !valid {
			return nil, huma.Error404NotFound("资源不存在")
		}
		if err := authorizeAsset(db.WithContext(ctx), in.Scope, in.Ref, auth.IsAdmin(ctx)); err != nil {
			return nil, err
		}
		if storage == nil {
			return nil, assetUnavailable()
		}
		location, err := storage.SignedURL(name)
		if err != nil {
			return nil, err
		}
		return &redirect{Location: location, CacheControl: "private, no-store", ReferrerPolicy: "no-referrer"}, nil
	}, func(op *huma.Operation) { op.DefaultStatus = http.StatusFound })
}

func assetDocumentID(scope string) (int64, bool) {
	raw, ok := strings.CutPrefix(scope, "doc-")
	id, err := strconv.ParseInt(raw, 10, 64)
	return id, ok && err == nil && id > 0 && raw == strconv.FormatInt(id, 10)
}

// 按字面量匹配整个文件名，避免将 .png 当作 .png.bak 的有效引用。
func assetPattern(link string) string {
	return regexp.QuoteMeta(link) + "([^A-Za-z0-9_.~%-]|$)"
}

// 只为当前仍在引用该链接且读者有权查看的内容签发下载地址。管理员可以预览未保存的文件。
func authorizeAsset(db *gorm.DB, scope, ref string, admin bool) error {
	link := assetPrefix + scope + "/" + dogecloud.EscapeName(ref)
	if admin {
		if _, ok := assetDocumentID(scope); !ok && !isCover(scope) {
			return huma.Error404NotFound("资源不存在")
		}
		return nil
	}
	switch scope {
	case categoryCover:
		var found int
		return affected(db.Model(&Category{}).Where("cover = ?", link).Select("1").Limit(1).Scan(&found))
	case bookCover:
		var books []struct {
			ID      int64
			ViewPwd string
		}
		if err := db.Model(&Book{}).Select("id, view_pwd").Where("cover = ? AND "+listed, link).Find(&books).Error; err != nil {
			return httpError(err)
		}
		for _, book := range books {
			if canRead(db.Statement.Context, "books", book.ID, book.ViewPwd) {
				return nil
			}
		}
	default:
		id, ok := assetDocumentID(scope)
		if !ok {
			return huma.Error404NotFound("资源不存在")
		}
		doc, err := loadGuardedDocument(db.Where("wiki_documents.content ~ ?", assetPattern(link)), id, false)
		if err != nil {
			return httpError(err)
		}
		if doc.canRead(db.Statement.Context, false) {
			return nil
		}
	}
	return huma.Error404NotFound("资源不存在")
}
