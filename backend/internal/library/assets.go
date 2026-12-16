package library

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"html"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	assetPrefix   = "/api/assets/"
	categoryCover = "category-cover"
	bookCover     = "book-cover"
	siteIcon      = "site-icon"
	siteBanner    = "site-banner"
)

func isCover(scope string) bool {
	return scope == categoryCover || scope == bookCover || scope == siteIcon || scope == siteBanner
}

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

func linkedObject(scope, encoded string) (string, bool) {
	ref, err := url.PathUnescape(encoded)
	if err != nil || dogecloud.EscapeName(ref) != encoded {
		return "", false
	}
	return objectName(scope, ref)
}

func validCover(cover, scope string) bool {
	if ref, ok := strings.CutPrefix(cover, assetPrefix+scope+"/"); ok {
		_, valid := linkedObject(scope, ref)
		return valid
	}
	return validExternalURL(cover)
}

func assetUnavailable() error {
	return huma.Error503ServiceUnavailable("文件服务未配置，请检查多吉云存储、加速域名和 CDN 鉴权密钥")
}

type assetCopy struct {
	Source               string `json:"source"`
	URL                  string `json:"url"`
	RequiresConfirmation bool   `json:"requiresConfirmation"`
	SourceTitle          string `json:"sourceTitle,omitempty"`
	SourceVisibility     string `json:"sourceVisibility,omitempty"`
	SourceState          string `json:"sourceState,omitempty"`
}

type copyResult struct {
	Assets       []assetCopy `json:"assets"`
	MissingCount int         `json:"missingCount"`
}

func registerAssets(api, admin huma.API, db *gorm.DB, storage *dogecloud.Client) {
	type lookupAsset struct {
		Target       string `path:"target"`
		Hash         string `query:"hash" required:"true" maxLength:"22"`
		OriginalHash string `query:"originalHash" maxLength:"22"`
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
	documentScope := func(ctx context.Context, id int64) (string, error) {
		err := db.WithContext(ctx).Select("id").Take(&Document{}, id).Error
		return "doc-" + strconv.FormatInt(id, 10), httpError(err)
	}
	huma.Post(admin, "/api/documents/{id}/assets/external", func(ctx context.Context, in *update[externalAsset]) (*assetResult, error) {
		if storage == nil {
			return nil, assetUnavailable()
		}
		scope, err := documentScope(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		file, err := in.Body.download(ctx, externalAssetClient)
		if err != nil {
			return nil, err
		}
		asset, err := storage.Upload(ctx, file.name, file.mediaType, "", file.data)
		if err != nil {
			return nil, err
		}
		return result(ctx, scope, asset)
	}, created)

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
			// ZIP 导入先上传、后统一创建文档。import 地址不能读取，写入时才绑定各篇的 ID。
			if target == "import" {
				return target, nil
			}
			id, err := strconv.ParseInt(target, 10, 64)
			if err != nil || id < 1 {
				return "", huma.Error422UnprocessableEntity("文档编号无效")
			}
			return documentScope(ctx, id)
		}
		huma.Get(admin, route, func(ctx context.Context, in *lookupAsset) (*assetResult, error) {
			scope, err := scopeFor(ctx, in.Target)
			if err != nil {
				return nil, err
			}
			var asset dogecloud.Asset
			if scope == "import" && in.OriginalHash != "" {
				asset, err = storage.FindExported(ctx, in.Hash, in.OriginalHash)
			} else {
				asset, err = storage.Find(ctx, in.Hash)
			}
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

	type copyAssets struct {
		URLs []string `json:"urls" nullable:"false" minItems:"1" maxItems:"100"`
	}
	huma.Post(admin, "/api/documents/{id}/assets/copy", func(ctx context.Context, in *update[copyAssets]) (*body[copyResult], error) {
		result, err := copyAssetLinks(ctx, db, storage, in.ID, in.Body.URLs)
		return &body[copyResult]{result}, httpError(err)
	})

	type readAsset struct {
		Scope string `path:"scope"`
		Ref   string `path:"ref"`
	}
	authorizedName := func(ctx context.Context, in *readAsset) (string, error) {
		name, valid := objectName(in.Scope, in.Ref)
		if !valid {
			return "", huma.Error404NotFound("资源不存在")
		}
		if err := authorizeAsset(db.WithContext(ctx), in.Scope, in.Ref, auth.IsAdmin(ctx)); err != nil {
			return "", err
		}
		if storage == nil {
			return "", assetUnavailable()
		}
		return name, nil
	}
	type redirect struct {
		Location       string `header:"Location"`
		CacheControl   string `header:"Cache-Control"`
		ReferrerPolicy string `header:"Referrer-Policy"`
	}
	huma.Get(api, assetPrefix+"{scope}/{ref}", func(ctx context.Context, in *readAsset) (*redirect, error) {
		name, err := authorizedName(ctx, in)
		if err != nil {
			return nil, err
		}
		location, err := storage.SignedURL(name)
		if err != nil {
			return nil, err
		}
		return &redirect{Location: location, CacheControl: "private, no-store", ReferrerPolicy: "no-referrer"}, nil
	}, func(op *huma.Operation) { op.DefaultStatus = http.StatusFound })

	// 浏览器打包 ZIP 时需要同源的原始字节。禁止浏览器以内联页面执行附件。
	type download struct {
		ContentType        string `header:"Content-Type"`
		ContentDisposition string `header:"Content-Disposition"`
		ContentTypeOptions string `header:"X-Content-Type-Options"`
		CacheControl       string `header:"Cache-Control"`
		Body               []byte `contentType:"application/octet-stream"`
	}
	huma.Get(api, assetPrefix+"{scope}/{ref}/download", func(ctx context.Context, in *readAsset) (*download, error) {
		name, err := authorizedName(ctx, in)
		if err != nil {
			return nil, err
		}
		data, err := storage.ReadAsset(ctx, name)
		if err != nil {
			return nil, err
		}
		return &download{
			ContentType: "application/octet-stream", ContentDisposition: "attachment",
			ContentTypeOptions: "nosniff", CacheControl: "private, no-store", Body: data,
		}, nil
	})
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

type assetCheck struct {
	exists bool
	err    error
}

func checkCloudAssets(ctx context.Context, storage *dogecloud.Client, files map[string]*assetCheck, timeout time.Duration) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var wg sync.WaitGroup
	limit := make(chan struct{}, 6)
	for name, result := range files {
		if err := ctx.Err(); err != nil {
			result.err = err
			continue
		}
		limit <- struct{}{}
		wg.Go(func() {
			defer func() { <-limit }()
			result.exists, result.err = storage.Exists(ctx, name)
		})
	}
	wg.Wait()
}

var assetEscapes = regexp.MustCompile(`\\([/_.~%:-])`)

// 编辑器按 Markdown 语法标记完整地址。只改标记内的部分，保留代码示例、锚点和下载后缀。
func resolveDuplicateAssets(ctx context.Context, storage *dogecloud.Client, targetID int64, content string) (string, error) {
	if !strings.ContainsRune(content, 0) {
		return content, nil
	}
	scope := "doc-" + strconv.FormatInt(targetID, 10)
	files := make(map[string]*assetCheck)
	var out strings.Builder
	for {
		before, rest, marked := strings.Cut(content, "\x00")
		out.WriteString(before)
		if !marked {
			break
		}
		link, tail, closed := strings.Cut(rest, "\x00")
		u, err := url.Parse(html.UnescapeString(assetEscapes.ReplaceAllString(link, "$1")))
		if !closed || err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
			(u.Scheme != "" && u.Scheme != "http" && u.Scheme != "https") {
			return "", huma.Error422UnprocessableEntity("站内资源地址无效，请修正后再创建副本")
		}
		path, local := strings.CutPrefix(u.EscapedPath(), assetPrefix)
		from, encoded, _ := strings.Cut(path, "/")
		_, document := assetDocumentID(from)
		name, valid := linkedObject(from, encoded)
		if !local || !document || !valid {
			return "", huma.Error422UnprocessableEntity(fmt.Sprintf("无法识别站内资源「%.120s」，请修正后再创建副本", link))
		}
		files[name] = &assetCheck{}
		out.WriteString(assetLink(scope, name))
		content = tail
	}
	if storage == nil {
		return "", assetUnavailable()
	}
	// 整篇副本不保留失效的旧地址。原文自己上传和转引的文件都要核实，每个对象只查一次。
	checkCloudAssets(ctx, storage, files, 30*time.Second)
	for name, file := range files {
		if file.err != nil {
			return "", huma.Error503ServiceUnavailable("暂时无法核实站内资源，未创建副本，请稍后重试")
		}
		if !file.exists {
			return "", huma.Error422UnprocessableEntity("找不到站内文件「" + dogecloud.Filename(name) + "」，请修复原文后再创建副本")
		}
	}
	return out.String(), nil
}

// 预检不写入目标正文、不签名，也不复制云端对象。
func copyAssetLinks(ctx context.Context, db *gorm.DB, storage *dogecloud.Client, target int64, urls []string) (copyResult, error) {
	targetID := strconv.FormatInt(target, 10)
	names := make(map[string]string)
	// 目标排在所有来源之前，一次查询判断两端的访客可见性，并按粘贴顺序返回。
	checks := [][]any{{targetID, "-1", ""}}
	for i, source := range urls {
		path, ok := strings.CutPrefix(source, assetPrefix)
		if !ok || names[source] != "" {
			continue
		}
		from, encoded, _ := strings.Cut(path, "/")
		id, ok := assetDocumentID(from)
		if !ok || id == target {
			continue
		}
		name, valid := linkedObject(from, encoded)
		if !valid {
			continue
		}
		names[source] = name
		checks = append(checks, []any{strconv.FormatInt(id, 10), strconv.Itoa(i), assetPattern(source)})
	}
	var rows []struct {
		Pos         int
		Title       string
		Visibility  string
		SourceState string
	}
	values := clause.Expr{SQL: "?", Vars: []any{checks}, WithoutParentheses: true}
	// 可见性与原地址是否还在正文中是两个独立条件。未匹配到地址不能说明用户执行过删除。
	err := db.WithContext(ctx).Raw(`SELECT refs.pos::int AS pos, documents.title,
		CASE WHEN NOT documents.visible AND documents.view_pwd = '' THEN 'hidden'
		     WHEN NOT (`+visibleDocument+`) THEN 'ancestorHidden'
		     WHEN NOT b.visible AND b.view_pwd = '' THEN 'private'
		     WHEN b.view_pwd <> '' OR NOT (`+publicDocument+`) THEN 'password'
		     ELSE 'public' END AS visibility,
		CASE WHEN documents.id IS NULL THEN 'deleted'
		     WHEN refs.pos <> '-1' AND documents.content !~ refs.pattern THEN 'removed'
		     ELSE '' END AS source_state
		FROM (VALUES ?) AS refs(doc_id, pos, pattern)
		LEFT JOIN documents ON documents.id = refs.doc_id::bigint
		LEFT JOIN books b ON b.id = documents.book_id
		ORDER BY refs.pos::int`, values).Scan(&rows).Error
	if err != nil {
		return copyResult{}, err
	}
	if len(rows) == 0 || rows[0].SourceState == "deleted" {
		return copyResult{}, gorm.ErrRecordNotFound
	}

	// 正常引用沿用原流程。只有失去来源的资源才查多吉云，同一对象每批只查一次。
	cloud := make(map[string]*assetCheck)
	for _, row := range rows[1:] {
		if row.SourceState != "" {
			cloud[names[urls[row.Pos]]] = &assetCheck{}
		}
	}
	if storage != nil && len(cloud) > 0 {
		checkCloudAssets(ctx, storage, cloud, 10*time.Second)
	}

	result := copyResult{Assets: make([]assetCopy, 0, len(rows)-1)}
	// 密码可能不同，不能假设两篇密码文档的读者相同。
	readableTarget := rows[0].Visibility == "public" || rows[0].Visibility == "password"
	for _, row := range rows[1:] {
		source := urls[row.Pos]
		name := names[source]
		if row.SourceState != "" {
			status := cloud[name]
			if storage == nil || status.err != nil {
				continue
			}
			if !status.exists {
				result.MissingCount++
				continue
			}
		}
		asset := assetCopy{
			Source: source, URL: assetLink("doc-"+targetID, name), SourceState: row.SourceState,
			RequiresConfirmation: row.SourceState != "" || (readableTarget && row.Visibility != "public"),
		}
		if asset.RequiresConfirmation && row.SourceState != "deleted" {
			asset.SourceTitle, asset.SourceVisibility = row.Title, row.Visibility
		}
		result.Assets = append(result.Assets, asset)
	}
	return result, nil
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
	case siteIcon, siteBanner:
		settings, err := LoadSiteSettings(db)
		if err != nil {
			return httpError(err)
		}
		if scope == siteIcon && settings.Icon == link || scope == siteBanner && settings.Banner == link {
			return nil
		}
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
		doc, err := loadGuardedDocument(db.Where("documents.content ~ ?", assetPattern(link)), id, false)
		if err != nil {
			return httpError(err)
		}
		if doc.canRead(db.Statement.Context, false) {
			return nil
		}
	}
	return huma.Error404NotFound("资源不存在")
}
