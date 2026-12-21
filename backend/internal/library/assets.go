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
	profileAvatar = "profile-avatar"
	profileBanner = "profile-banner"
)

func isCover(scope string) bool {
	return scope == categoryCover || scope == bookCover || scope == siteIcon ||
		scope == profileAvatar || scope == profileBanner
}

func assetLink(scope, name string) string {
	return assetPrefix + scope + "/" + dogecloud.EscapeName(name)
}

// 上传封面时分类或手册可能尚未创建。每次选用分配独立地址。
func coverLink(scope, name string, userID int64) string {
	token := strconv.FormatInt(userID, 10) + "-" + rand.Text()
	return assetLink(scope, token+"."+name)
}

func splitCover(ref string) (int64, string) {
	token, name, ok := strings.Cut(ref, ".")
	raw, token, scoped := strings.Cut(token, "-")
	userID, err := strconv.ParseInt(raw, 10, 64)
	if !scoped || err != nil || userID <= 0 || raw != strconv.FormatInt(userID, 10) {
		return 0, ""
	}
	if !ok || token == "" || strings.Trim(token, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") != "" {
		return 0, ""
	}
	return userID, name
}

// ref 是 Go 路由已解码的一个路径段。仅在读取之前保存的引用时兼容旧格式。
func objectName(ref string) (string, bool) {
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

func linkedObject(encoded string) (string, bool) {
	ref, err := url.PathUnescape(encoded)
	if err != nil || dogecloud.EscapeName(ref) != encoded {
		return "", false
	}
	return objectName(ref)
}

func validCover(cover, scope string, userID int64) bool {
	if ref, ok := strings.CutPrefix(cover, assetPrefix+scope+"/"); ok {
		owner, encoded := splitCover(ref)
		_, valid := linkedObject(encoded)
		return owner == userID && valid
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

func registerAssets(api, member huma.API, db *gorm.DB, storage *dogecloud.Client) {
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
			data, err := storage.ForUser(auth.UserID(ctx)).ReadCover(ctx, asset.Name)
			if err != nil {
				return nil, err
			}
			asset.ContentType, err = validateCoverImage(data)
			if err != nil {
				return nil, err
			}
		}
		out := &assetResult{CacheControl: "no-store"}
		out.Body.Asset = asset
		if asset.Name != "" {
			if isCover(scope) {
				out.Body.URL = coverLink(scope, asset.Name, auth.UserID(ctx))
			} else {
				out.Body.URL = assetLink(scope, asset.Name)
			}
		}
		return out, nil
	}
	documentScope := func(ctx context.Context, id int64) (string, error) {
		owned, err := ownsDocument(db.WithContext(ctx), auth.UserID(ctx), id)
		if err == nil && !owned {
			err = gorm.ErrRecordNotFound
		}
		return "doc-" + strconv.FormatInt(id, 10), httpError(err)
	}
	huma.Post(member, "/api/documents/{id}/assets/external", func(ctx context.Context, in *update[externalAsset]) (*assetResult, error) {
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
		asset, err := storage.ForUser(auth.UserID(ctx)).Upload(ctx, file.name, file.mediaType, "", file.data)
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
			if covers && target == siteIcon && !auth.IsAdmin(ctx) {
				return "", huma.Error403Forbidden("仅管理员可以修改站点图片")
			}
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
		huma.Get(member, route, func(ctx context.Context, in *lookupAsset) (*assetResult, error) {
			scope, err := scopeFor(ctx, in.Target)
			if err != nil {
				return nil, err
			}
			var asset dogecloud.Asset
			files := storage.ForUser(auth.UserID(ctx))
			if scope == "import" && in.OriginalHash != "" {
				asset, err = files.FindExported(ctx, in.Hash, in.OriginalHash)
			} else {
				asset, err = files.Find(ctx, in.Hash)
			}
			if err != nil {
				return nil, err
			}
			return result(ctx, scope, asset)
		})
		huma.Post(member, route, func(ctx context.Context, in *uploadAsset) (*assetResult, error) {
			scope, err := scopeFor(ctx, in.Target)
			if err != nil {
				return nil, err
			}
			if covers {
				in.ContentType, err = validateCoverImage(in.RawBody)
				if err != nil {
					return nil, err
				}
			}
			asset, err := storage.ForUser(auth.UserID(ctx)).Upload(ctx, in.Filename, in.ContentType, in.SourceHash, in.RawBody)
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
	huma.Post(member, "/api/documents/{id}/assets/copy", func(ctx context.Context, in *update[copyAssets]) (*body[copyResult], error) {
		result, err := copyAssetLinks(ctx, db, storage, in.ID, in.Body.URLs)
		return &body[copyResult]{result}, httpError(err)
	})

	type readAsset struct {
		Scope string `path:"scope"`
		Ref   string `path:"ref"`
	}
	authorizedFile := func(ctx context.Context, in *readAsset) (*dogecloud.Client, string, error) {
		ref := in.Ref
		var owner int64
		if isCover(in.Scope) {
			owner, ref = splitCover(ref)
		}
		name, valid := objectName(ref)
		if !valid {
			return nil, "", huma.Error404NotFound("资源不存在")
		}
		owner, err := authorizeAsset(db.WithContext(ctx), in.Scope, in.Ref, owner)
		if err != nil {
			return nil, "", err
		}
		if owner <= 0 {
			return nil, "", huma.Error404NotFound("资源不存在")
		}
		if storage == nil {
			return nil, "", assetUnavailable()
		}
		return storage.ForUser(owner), name, nil
	}
	type redirect struct {
		Location       string `header:"Location"`
		CacheControl   string `header:"Cache-Control"`
		ReferrerPolicy string `header:"Referrer-Policy"`
	}
	huma.Get(api, assetPrefix+"{scope}/{ref}", func(ctx context.Context, in *readAsset) (*redirect, error) {
		files, name, err := authorizedFile(ctx, in)
		if err != nil {
			return nil, err
		}
		location, err := files.SignedURL(name)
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
		files, name, err := authorizedFile(ctx, in)
		if err != nil {
			return nil, err
		}
		data, err := files.ReadAsset(ctx, name)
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

// 只改写编辑器标记的地址，保留代码示例、锚点和下载后缀。
// 创建副本时不查询云端，缺图由阅读器在加载失败时显示占位。
func resolveDuplicateAssets(db *gorm.DB, sourceID, targetID int64, content string) (string, error) {
	if !strings.ContainsRune(content, 0) {
		return content, nil
	}
	type reference struct {
		index int
		name  string
	}
	parts := strings.Split(content, "\x00")
	refs := make(map[int64][]reference)
	var sources []int64
	for i := 1; i < len(parts); i += 2 {
		link := parts[i]
		u, err := url.Parse(html.UnescapeString(assetEscapes.ReplaceAllString(link, "$1")))
		if i+1 == len(parts) || err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
			(u.Scheme != "" && u.Scheme != "http" && u.Scheme != "https") {
			return "", huma.Error422UnprocessableEntity("站内资源地址无效，请修正后再创建副本")
		}
		path, local := strings.CutPrefix(u.EscapedPath(), assetPrefix)
		from, encoded, _ := strings.Cut(path, "/")
		id, document := assetDocumentID(from)
		name, valid := linkedObject(encoded)
		if !local || !document || !valid {
			return "", huma.Error422UnprocessableEntity(fmt.Sprintf("无法识别站内资源「%.120s」，请修正后再创建副本", link))
		}
		if id != sourceID && refs[id] == nil {
			sources = append(sources, id)
		}
		refs[id] = append(refs[id], reference{i, name})
	}
	// 他人文档的引用保留原址。已删除的来源仍可从本人目录恢复同名文件。
	if len(sources) > 0 {
		var foreign []int64
		if err := db.Table("documents").Where("id IN ? AND user_id <> ?", sources, auth.UserID(db.Statement.Context)).
			Pluck("id", &foreign).Error; err != nil {
			return "", err
		}
		for _, id := range foreign {
			delete(refs, id)
		}
	}
	scope := "doc-" + strconv.FormatInt(targetID, 10)
	for _, links := range refs {
		for _, ref := range links {
			parts[ref.index] = assetLink(scope, ref.name)
		}
	}
	return strings.Join(parts, ""), nil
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
		name, valid := linkedObject(encoded)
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
		LEFT JOIN documents ON documents.id = refs.doc_id::bigint AND documents.user_id = ?
		LEFT JOIN books b ON b.id = documents.book_id
		ORDER BY refs.pos::int`, values, auth.UserID(ctx)).Scan(&rows).Error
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
		checkCloudAssets(ctx, storage.ForUser(auth.UserID(ctx)), cloud, 10*time.Second)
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

// 仅作者可预览未保存的文件。访客（包括访问别人的管理员）须通过来源和引用检查。
func authorizeAsset(db *gorm.DB, scope, ref string, owner int64) (int64, error) {
	link := assetPrefix + scope + "/" + dogecloud.EscapeName(ref)
	ctx := db.Statement.Context
	userID := auth.UserID(ctx)
	switch scope {
	case siteIcon:
		if owner != 1 {
			break
		}
		if auth.IsAdmin(ctx) {
			return owner, nil
		}
		settings, err := LoadSiteSettings(db)
		if err != nil {
			return 0, httpError(err)
		}
		if settings.Icon == link {
			return owner, nil
		}
	case profileAvatar, profileBanner:
		if userID == owner {
			return owner, nil
		}
		profile, err := loadUserProfile(db, owner)
		if err != nil {
			return 0, httpError(err)
		}
		if scope == profileAvatar && profile.Avatar == link || scope == profileBanner && profile.Banner == link {
			return owner, nil
		}
	case categoryCover:
		if userID == owner {
			return owner, nil
		}
		var found int
		return owner, affected(db.Model(&Category{}).Where("user_id = ? AND cover = ? AND "+listedCategory, owner, link).
			Select("1").Limit(1).Scan(&found))
	case bookCover:
		if userID == owner {
			return owner, nil
		}
		var books []struct {
			ID      int64
			ViewPwd string
		}
		if err := db.Model(&Book{}).Select("id, view_pwd").Where("user_id = ? AND cover = ? AND "+listed, owner, link).Find(&books).Error; err != nil {
			return 0, httpError(err)
		}
		for _, book := range books {
			if canRead(ctx, "books", book.ID, book.ViewPwd) {
				return owner, nil
			}
		}
	default:
		id, ok := assetDocumentID(scope)
		if !ok {
			break
		}
		if userID > 0 {
			owned, err := ownsDocument(db, userID, id)
			if err != nil {
				return 0, httpError(err)
			}
			if owned {
				return userID, nil
			}
		}
		doc, err := loadGuardedDocument(db.Where("documents.content ~ ?", assetPattern(link)), id, false)
		if err != nil {
			return 0, httpError(err)
		}
		if doc.canRead(ctx, false) {
			return doc.UserID, nil
		}
	}
	return 0, huma.Error404NotFound("资源不存在")
}
