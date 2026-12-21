package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"gorm.io/gorm"
)

// 原文件 "{}" 的 SHA-256 前 16 字节。
const assetHash = "RBNvo1WzZ4oRRq0W9-hkng"

// 每个目录下只允许每个指纹上传一次，CDN 回读必须带签名。
type assetStore map[string]string

func (s assetStore) RoundTrip(req *http.Request) (*http.Response, error) {
	query := req.URL.Query()
	var body string
	switch {
	case req.Method == "GET" && req.URL.Path == "/oss/file/list.json":
		body = `{"code":200,"data":{"files":[]}}`
		for key, data := range s {
			if strings.HasPrefix(key, query.Get("prefix")) {
				body = fmt.Sprintf(`{"code":200,"data":{"files":[{"key":%q,"fsize":%d,"class":0,"type":"file"}]}}`, key, len(data))
			}
		}
	case req.Method == "PUT" && req.URL.Path == "/oss/upload/put.json":
		key := query.Get("key")
		dir, name := path.Split(key)
		if (dir != "users/1/assets/" && dir != "users/2/assets/") || len(name) < 22 {
			return nil, fmt.Errorf("无效的存储路径 %s", key)
		}
		if strings.HasSuffix(name, ".svg") && req.Header.Get("Content-Type") != "image/svg+xml" {
			return nil, fmt.Errorf("SVG 类型错误")
		}
		for existing := range s {
			if strings.HasPrefix(existing, dir+name[:22]) {
				return nil, fmt.Errorf("重复写入 %s", key)
			}
		}
		data, err := io.ReadAll(req.Body)
		if err != nil {
			return nil, err
		}
		s[key] = string(data)
		body = fmt.Sprintf(`{"code":200,"data":{"bucket":"wiki","key":%q}}`, key)
	case req.Method == "GET" && req.URL.Host == "cdn.example.com" && query.Get("auth_key") != "":
		body = s[strings.TrimPrefix(req.URL.Path, "/")]
	default:
		return nil, fmt.Errorf("意外的存储请求 %s %s", req.Method, req.URL)
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestSVGCoverUploadAndReuse(t *testing.T) {
	tx := testSite(t)
	t.Setenv("DOGECLOUD_ACCESS_KEY", "test")
	t.Setenv("DOGECLOUD_SECRET_KEY", "test")
	t.Setenv("DOGECLOUD_BUCKET", "wiki")
	t.Setenv("DOGECLOUD_PUBLIC_URL", "https://cdn.example.com")
	t.Setenv("DOGECLOUD_CDN_AUTH_KEY", "test")
	store := assetStore{}
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()
	http.DefaultTransport = store
	handler, _ := newHandler(tx, testAuth(t, tx), nil)
	request := testRequests(t, &handler)
	admin := loginWithCode(t, request)
	const svg = `<?xml version="1.0" standalone="no"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10Z"/></svg>`
	sum := sha256.Sum256([]byte(svg))
	hash := base64.RawURLEncoding.EncodeToString(sum[:16])
	check := func(res *httptest.ResponseRecorder, scope string) {
		t.Helper()
		var got struct{ ContentType, URL string }
		if json.Unmarshal(res.Body.Bytes(), &got) != nil || got.ContentType != "image/svg+xml" ||
			!strings.HasPrefix(got.URL, "/api/assets/"+scope+"/1-") || !strings.HasSuffix(got.URL, "_cover.svg") {
			t.Fatalf("SVG 封面响应有误：%d %s", res.Code, res.Body)
		}
	}
	check(request("POST", "assets/book-cover?filename=cover.svg", svg, admin, 201), "book-cover")
	check(request("GET", "assets/site-icon?hash="+hash, "", admin, 200), "site-icon")
	for key, data := range store {
		if len(store) != 1 || data != svg {
			t.Fatalf("应以 image/svg+xml 原样上传一次：%s", key)
		}
		// 云端对象的文件名没变，复用时仍须检查实际内容。
		store[key] = "<html/>"
	}
	request("GET", "assets/category-cover?hash="+hash, "", admin, 422)
}

func checkMemberAssets(t *testing.T, db *gorm.DB, admin, member *http.Cookie, request wikiRequest) {
	t.Helper()
	store := &cleanupStore{assetStore: assetStore{}}
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()
	http.DefaultTransport = store
	upload := func(path, data string, owner *http.Cookie) string {
		t.Helper()
		res := request("POST", path, data, owner, 201)
		var file struct{ URL string }
		if json.Unmarshal(res.Body.Bytes(), &file) != nil || file.URL == "" {
			t.Fatalf("附件上传失败：%s", res.Body)
		}
		return file.URL
	}
	request("POST", "assets/site-icon?filename=site.png", "{}", member, 403)
	request("GET", "assets/site-banner?hash="+assetHash, "", member, 422)
	request("POST", "documents/1/assets?filename=forbidden.json", "{}", member, 404)
	request("GET", "documents/2/assets?hash="+assetHash, "", admin, 404)
	request("POST", "documents/2/assets/external", `{"url":"http://127.0.0.1/image.png","kind":"image"}`, admin, 404)
	first := upload("documents/1/assets?filename=site.json", "{}", admin)
	const lookup = "documents/import/assets?hash=" + assetHash + "&originalHash=" + assetHash
	if res := request("GET", lookup, "", member, 200); strings.TrimSpace(res.Body.String()) != "{}" {
		t.Fatalf("导入不能复用其他人的附件：%s", res.Body)
	}
	second := upload("documents/2/assets?filename=member.json", "{}", member)
	if res := request("GET", lookup, "", member, 200); !strings.Contains(res.Body.String(), "_member.json") {
		t.Fatalf("导入没有复用自己的附件：%s", res.Body)
	}
	request("GET", first, "", member, 404)
	request("GET", second, "", admin, 404)
	request("GET", second+"/download", "", admin, 404)
	const prefix = "users/2/assets/"
	if res := request("GET", second, "", member, 302); !strings.Contains(res.Header().Get("Location"), "/"+prefix) {
		t.Fatalf("签名目录错误：%s", res.Header())
	}
	copyBody := `{"urls":["` + second + `"]}`
	request("POST", "documents/2/assets/copy", copyBody, admin, 404)
	if res := request("POST", "documents/1/assets/copy", copyBody, admin, 200); !strings.Contains(res.Body.String(), `"assets":[]`) {
		t.Fatalf("复制资源泄露了成员信息：%s", res.Body)
	}
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	if err != nil {
		t.Fatal(err)
	}
	cover := upload("assets/category-cover?filename=cover.png", string(png), member)
	category := `{"name":"分类","description":"","cover":"` + cover + `"}`
	request("PUT", "categories/1", category, admin, 422)
	request("PUT", "categories/2", category, member, 200)
	request("GET", cover, "", admin, 404)
	request("GET", cover, "", member, 302)
	const used = assetHash + "_20000101-000000_private.txt"
	const unused = assetHash + "_20000101-000000_secret.txt"
	store.assetStore[prefix+used], store.assetStore[prefix+unused] = "used", "unused"
	content := "![](" + second + ") ![](/api/assets/doc-2/" + used + ")"
	request("PUT", "documents/2", fmt.Sprintf(`{"title":"附件","content":%q,"version":1}`, content), member, 200)
	request("GET", second, "", admin, 404)
	request("PUT", "books/2/permission", `{"permission":"public"}`, member, 200)
	request("GET", cover, "", nil, 302)
	if res := request("GET", second+"/download", "", admin, 200); res.Body.String() != "{}" {
		t.Fatalf("未能读取公开的成员附件：%s", res.Body)
	}
	// 同一篇里，本人的附件跟随副本，其他作者的附件仍由来源文档授权。
	marked := "![](\x00" + first + "\x00) ![](\x00" + second + "\x00) [下载](\x00" + second + "\x00/download#file)"
	plain := strings.ReplaceAll(marked, "\x00", "")
	request("PUT", "documents/1", fmt.Sprintf(`{"title":"引用","content":%q,"version":1}`, plain), admin, 200)
	body, _ := json.Marshal(library.DuplicateDocument{Version: 2, Content: marked})
	res := request("POST", "documents/1/duplicate", string(body), admin, 201)
	var duplicate library.DuplicateResult
	if err := json.Unmarshal(res.Body.Bytes(), &duplicate); err != nil {
		t.Fatal(err)
	}
	want := strings.Replace(plain, "/doc-1/", fmt.Sprintf("/doc-%d/", duplicate.Document.ID), 1)
	if duplicate.Document.Content != want {
		t.Fatalf("副本应只改写本人附件，得到 %q，期望 %q", duplicate.Document.Content, want)
	}
	// 站长文档中的同名引用不能阻止成员目录的清理。
	if err := db.Exec("UPDATE documents SET content = ? WHERE id = 1", "/api/assets/doc-1/"+unused).Error; err != nil {
		t.Fatal(err)
	}
	raw := request("POST", "admin/cleanup/scan", "", admin, 200).Body.String()
	var scan struct {
		Candidates []struct{ Name string }
		Usage      []struct{ UserID, Count, Bytes int }
	}
	if json.Unmarshal([]byte(raw), &scan) != nil || len(scan.Candidates) != 1 ||
		!strings.HasPrefix(scan.Candidates[0].Name, "private:") || strings.Contains(raw, unused) || strings.Contains(raw, used) {
		t.Fatalf("扫描泄露文件名或错误识别引用：%s", raw)
	}
	if len(scan.Usage) != 2 || !slices.Contains(scan.Usage, struct{ UserID, Count, Bytes int }{2, 4, len(png) + 12}) {
		t.Fatalf("成员目录占用统计有误：%s", raw)
	}
	run := func(name string) {
		request("POST", "admin/cleanup/run", fmt.Sprintf(`{"bucket":"wiki","names":[%q]}`, name), admin, 200)
	}
	run(unused)
	if len(store.deleted) != 0 {
		t.Fatal("不能用裸文件名删除其他用户的附件")
	}
	run(scan.Candidates[0].Name)
	if !slices.Equal(store.deleted, []string{prefix + unused}) {
		t.Fatalf("匿名清理删除了错误的文件：%v", store.deleted)
	}
}

func checkAssetScopes(t *testing.T, store assetStore, cookie *http.Cookie,
	request func(string, string, string, *http.Cookie, int) *httptest.ResponseRecorder) {
	t.Helper()
	assetURL := func(res *httptest.ResponseRecorder, scope string) string {
		t.Helper()
		var asset struct{ URL string }
		if json.Unmarshal(res.Body.Bytes(), &asset) != nil || !strings.HasPrefix(asset.URL, "/api/assets/"+scope+"/") {
			t.Fatalf("附件地址有误：%s", res.Body)
		}
		return asset.URL
	}
	redirect := func(link string, session *http.Cookie, data string) {
		t.Helper()
		headers := request("GET", link, "", session, 302).Header()
		u, err := url.Parse(headers.Get("Location"))
		if err != nil || u.Scheme != "https" || u.Host != "cdn.example.com" || u.Query().Get("auth_key") == "" ||
			store[strings.TrimPrefix(u.Path, "/")] != data || !strings.Contains(headers.Get("Cache-Control"), "no-store") {
			t.Fatalf("附件未跳转到签名地址：%v", headers)
		}
		res := request("GET", link+"/download", "", session, 200)
		headers = res.Header()
		if res.Body.String() != data || headers.Get("Content-Type") != "application/octet-stream" ||
			headers.Get("Content-Disposition") != "attachment" || headers.Get("X-Content-Type-Options") != "nosniff" ||
			!strings.Contains(headers.Get("Cache-Control"), "no-store") || headers.Get("Location") != "" {
			t.Fatalf("导出附件应返回原始文件并禁用内联预览和缓存：%v", headers)
		}
	}
	type copiedAsset struct {
		Source               string `json:"source"`
		URL                  string `json:"url"`
		RequiresConfirmation bool   `json:"requiresConfirmation"`
		SourceState          string `json:"sourceState"`
	}
	checkCopies := func(target int, urls []string, want ...copiedAsset) int {
		t.Helper()
		input, err := json.Marshal(map[string][]string{"urls": urls})
		if err != nil {
			t.Fatal(err)
		}
		res := request("POST", fmt.Sprintf("documents/%d/assets/copy", target), string(input), cookie, 200)
		var out struct {
			Assets       []copiedAsset `json:"assets"`
			MissingCount int           `json:"missingCount"`
		}
		if json.Unmarshal(res.Body.Bytes(), &out) != nil || out.Assets == nil || !slices.Equal(out.Assets, want) {
			t.Fatalf("预期复制到文档 %d 的资源为 %+v，实际响应 %s", target, want, res.Body)
		}
		return out.MissingCount
	}

	checkVisibility := func(source, visibility, state string) {
		t.Helper()
		res := request("POST", "documents/1/assets/copy", `{"urls":["`+source+`"]}`, cookie, 200)
		var out struct {
			Assets []struct {
				SourceTitle, SourceVisibility, SourceState string
				RequiresConfirmation                       bool
			} `json:"assets"`
		}
		if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil || len(out.Assets) != 1 {
			t.Fatalf("来源文档预检失败：%s", res.Body)
		}
		asset := out.Assets[0]
		if !asset.RequiresConfirmation || asset.SourceTitle != "孙文档" || asset.SourceVisibility != visibility || asset.SourceState != state {
			t.Fatalf("来源可见性与引用状态应分别返回 %q、%q，得到 %+v", visibility, state, asset)
		}
	}

	const external = "documents/1/assets/external"
	const privateURL = `{"url":"http://127.0.0.1/image.png","kind":"image"}`
	request("POST", external, privateURL, nil, 401)
	request("POST", "documents/99/assets/external", privateURL, cookie, 404)
	request("POST", external, privateURL, cookie, 422)
	request("POST", external, `{"url":"https://example.invalid/","kind":"link"}`, cookie, 422)
	request("GET", "documents/1/assets?hash=bad", "", cookie, 422)
	request("GET", "documents/99/assets?hash="+assetHash, "", cookie, 404)
	if res := request("GET", "documents/1/assets?hash="+assetHash, "", cookie, 200); strings.TrimSpace(res.Body.String()) != "{}" {
		t.Fatalf("未命中时应返回空对象：%s", res.Body)
	}
	const filename = "配置 +#(100%).json"
	first := assetURL(request("POST", "documents/1/assets?filename="+url.QueryEscape(filename), "{}", cookie, 201), "doc-1")
	const docPrefix = "/api/assets/doc-1/"
	const encoded = "%E9%85%8D%E7%BD%AE%20%2B%23%28100%25%29.json"
	if !regexp.MustCompile("^" + docPrefix + assetHash + `_[0-9]{8}-[0-9]{6}_` + regexp.QuoteMeta(encoded) + "$").MatchString(first) {
		t.Fatalf("附件地址应包含指纹、时间和转义后的原名：%s", first)
	}
	hit := request("GET", "documents/2/assets?hash="+assetHash, "", cookie, 200)
	retry := request("POST", "documents/2/assets?filename=renamed.json", "{}", cookie, 201)
	if assetURL(hit, "doc-2") != assetURL(retry, "doc-2") || !strings.Contains(hit.Body.String(), `"size":2`) {
		t.Fatal("改名后应复用文档 2 的附件地址与原始大小")
	}
	redirect(first, cookie, "{}")
	request("GET", first, "", nil, 404)
	request("GET", first+"/download", "", nil, 404)
	request("PUT", "documents/1", `{"title":"文档","content":"[配置](`+first+` \"attachment\")","version":2}`, cookie, 200)
	redirect(first, nil, "{}")
	request("GET", strings.TrimSuffix(first, ".json"), "", nil, 404)

	// 即使正文包含该地址，也不能读取或复制整个对象名经 Base64URL 编码的资源。
	name, err := url.PathUnescape(strings.TrimPrefix(first, docPrefix))
	if err != nil {
		t.Fatal(err)
	}
	encodedURL := docPrefix + base64.RawURLEncoding.EncodeToString([]byte(name))
	request("PUT", "documents/1", `{"title":"文档","content":"[配置](`+encodedURL+`)","version":3}`, cookie, 200)
	request("GET", encodedURL, "", nil, 404)
	request("GET", encodedURL+"/download", "", cookie, 404)
	checkCopies(2, []string{encodedURL})
	invalidCover := "/api/assets/category-cover/1-ABC." + strings.TrimPrefix(encodedURL, docPrefix)
	request("GET", invalidCover, "", cookie, 404)
	request("PUT", "categories/1", `{"name":"知识库","description":"","cover":"`+invalidCover+`"}`, cookie, 422)
	request("GET", "assets/book-cover?hash="+assetHash, "", cookie, 422)
	// 提交转码后的图片时，即使请求体有效，命中的原文件也可能是普通附件。
	webp, err := base64.StdEncoding.DecodeString("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA")
	if err != nil {
		t.Fatal(err)
	}
	request("POST", "assets/book-cover?filename=cover.webp&sourceHash="+assetHash, string(webp), cookie, 422)
	request("POST", "assets/category-cover?filename=bad.png", "{}", cookie, 422)
	request("POST", "assets/book-cover?filename=big.png", strings.Repeat("x", (5<<20)+1), cookie, 413)

	const pngHash = "QxztaRaiohoVbjhwGv5Vuw"
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	if err != nil {
		t.Fatal(err)
	}
	image := string(png)
	category := assetURL(request("POST", "assets/category-cover?filename="+url.QueryEscape("封面+ 1.png"), image, cookie, 201), "category-cover")
	book := assetURL(request("GET", "assets/book-cover?hash="+pngHash, "", cookie, 200), "book-cover")
	doc := assetURL(request("GET", "documents/4/assets?hash="+pngHash, "", cookie, 200), "doc-4")
	copyBook := assetURL(request("POST", "assets/book-cover?filename=copy.png", image, cookie, 201), "book-cover")
	suffix := "." + strings.TrimPrefix(doc, "/api/assets/doc-4/")
	if !strings.HasSuffix(doc, "_%E5%B0%81%E9%9D%A2%2B%201.png") || !strings.HasSuffix(category, suffix) || !strings.HasSuffix(book, suffix) {
		t.Fatalf("正文和封面地址应保留同一存储文件名：%s %s %s", doc, category, book)
	}
	if copyBook == book || len(store) != 2 {
		t.Fatal("同图应复用存储对象，为每次选用的封面生成独立地址")
	}
	for _, link := range []string{category, book, doc} {
		request("GET", link, "", nil, 404)
	}
	request("PUT", "categories/1", `{"name":"知识库","description":"","cover":"`+book+`"}`, cookie, 422)
	request("PUT", "categories/1", `{"name":"知识库","description":"","cover":"`+category+`"}`, cookie, 200)
	redirect(category, nil, image)
	request("PUT", "categories/1", `{"name":"知识库","description":"","cover":""}`, cookie, 200)
	request("GET", category, "", nil, 404)

	icon := assetURL(request("POST", "assets/site-icon?filename=icon.png", image, cookie, 201), "site-icon")
	request("GET", "assets/site-banner?hash="+pngHash, "", cookie, 422)
	request("GET", icon, "", nil, 404)
	const settings = `{"name":"站点","brand":"导航","icon":%q,"allowRegistration":false,"requireApproval":true}`
	request("PUT", "site-settings", fmt.Sprintf(settings, book), cookie, 422)
	request("PUT", "site-settings", fmt.Sprintf(settings, icon), cookie, 200)
	redirect(icon, nil, image)
	request("PUT", "site-settings", fmt.Sprintf(settings, ""), cookie, 200)
	request("GET", icon, "", nil, 404)

	const copyRoute = "documents/1/assets/copy"
	copyBody := `{"urls":["` + doc + `"]}`
	request("POST", copyRoute, copyBody, nil, 401)
	request("POST", copyRoute, `{"urls":[]}`, cookie, 422)
	request("POST", copyRoute, `{"urls":[`+strings.Repeat(`"",`, 100)+`""]}`, cookie, 422)
	request("POST", "documents/99/assets/copy", copyBody, cookie, 404)
	other := assetURL(request("GET", "documents/1/assets?hash="+pngHash, "", cookie, 200), "doc-1")
	// 有云端文件但来源正文没有引用，不允许静默转换。
	checkCopies(1, []string{doc}, copiedAsset{doc, other, true, "removed"})
	// 一次粘贴中包含图片、音频、视频和文件附件，按首次出现顺序返回各自的站内地址。
	audio := assetURL(request("POST", "documents/4/assets?filename=audio.mp3", "ID3-test", cookie, 201), "doc-4")
	video := assetURL(request("POST", "documents/4/assets?filename=video.mp4", "ftyp-test", cookie, 201), "doc-4")
	file := assetURL(request("GET", "documents/4/assets?hash="+assetHash, "", cookie, 200), "doc-4")
	mixed := fmt.Sprintf("![](%s)\n<audio src=%q controls></audio>\n<video controls><source src=%q></video>\n[配置](%s \"attachment\")", doc, audio, video, file)
	request("PUT", "documents/4", fmt.Sprintf(`{"title":"孙文档","content":%q,"version":1}`, mixed), cookie, 200)
	sources := []string{doc, audio, video, file}
	contents := []string{image, "ID3-test", "ftyp-test", "{}"}
	var copies []copiedAsset
	for i, source := range sources {
		redirect(source, nil, contents[i])
		copies = append(copies, copiedAsset{source, strings.Replace(source, "/doc-4/", "/doc-1/", 1), false, ""})
	}
	checkCopies(1, append(sources, audio), copies...)
	deleted := strings.Replace(doc, "doc-4", "doc-99", 1)
	checkCopies(4, []string{doc})
	checkCopies(1, []string{doc, doc, category, book, "https://example.com" + doc,
		strings.Replace(doc, "doc-4", "doc-04", 1), deleted,
		strings.TrimSuffix(doc, ".png"), doc + "?extra", doc + "%", doc + "/x"}, copiedAsset{doc, other, false, ""}, copiedAsset{deleted, other, true, "deleted"})
	// 密码来源的每项资源均须确认。预检不改变来源权限，也不会提前授权给目标文档读者。
	request("PUT", "documents/4/permission", `{"permission":"password","password":"source-secret"}`, cookie, 200)
	for i := range copies {
		copies[i].RequiresConfirmation = true
	}
	checkCopies(1, sources, copies...)
	checkVisibility(file, "password", "")
	for _, asset := range copies {
		request("GET", asset.Source, "", nil, 404)
		request("GET", asset.URL, "", nil, 404)
	}
	copied := strings.ReplaceAll(mixed, "/doc-4/", "/doc-1/")
	request("PUT", "documents/1", fmt.Sprintf(`{"title":"文档","content":%q,"version":4}`, copied), cookie, 200)
	request("PUT", "documents/4/permission", `{"permission":"hidden"}`, cookie, 200)
	checkVisibility(doc, "hidden", "")
	third := strings.Replace(doc, "doc-4", "doc-3", 1)
	checkCopies(3, []string{other, book, doc, other}, copiedAsset{other, third, false, ""}, copiedAsset{doc, third, true, ""})
	for i, asset := range copies {
		request("GET", asset.Source, "", nil, 404)
		redirect(asset.URL, nil, contents[i])
	}
	request("PUT", "documents/4/permission", `{"permission":"public"}`, cookie, 200)
	redirect(doc, nil, image)
	request("PUT", "documents/2/permission", `{"permission":"hidden"}`, cookie, 200)
	checkVisibility(doc, "ancestorHidden", "")
	checkCopies(3, []string{doc, deleted}, copiedAsset{doc, third, false, ""}, copiedAsset{deleted, third, true, "deleted"})
	request("GET", doc, "", nil, 404)
	request("GET", doc+"/download", "", nil, 404)
	redirect(doc, cookie, image)
	redirect(other, nil, image)
	request("PUT", "documents/2/permission", `{"permission":"public"}`, cookie, 200)

	request("PUT", "books/1", fmt.Sprintf(`{"categoryId":1,"path":"public","title":"手册","cover":%q,"description":"","position":0}`, book), cookie, 200)
	request("POST", "books", `{"categoryId":1,"path":"other","title":"另一手册","cover":"","description":"","position":0,"visible":true}`, cookie, 201)
	created := request("POST", "documents", `{"bookId":2,"title":"副本","content":""}`, cookie, 201)
	var target struct{ ID int }
	if err := json.Unmarshal(created.Body.Bytes(), &target); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("documents/%d", target.ID)
	independent := strings.Replace(doc, "/doc-4/", fmt.Sprintf("/doc-%d/", target.ID), 1)
	checkCopies(target.ID, []string{doc}, copiedAsset{doc, independent, false, ""})
	request("PUT", path, `{"title":"副本","content":"![](`+independent+`)","version":1}`, cookie, 200)
	request("PUT", "books/1/permission", `{"permission":"hidden"}`, cookie, 200)
	checkCopies(target.ID, []string{doc}, copiedAsset{doc, independent, true, ""})
	redirect(independent, nil, image)
	request("GET", book, "", nil, 404)
	request("GET", doc, "", nil, 404)
	redirect(book, cookie, image)
	request("PUT", "books/1/permission", `{"permission":"public"}`, cookie, 200)
	redirect(book, nil, image)
	request("GET", copyBook, "", nil, 404)
	redirect(doc, nil, image)
	request("PUT", "documents/4", `{"title":"孙文档","content":"","version":2}`, cookie, 200)
	request("GET", doc, "", nil, 404)
	request("GET", doc+"/download", "", nil, 404)
	// 上级仍引用子文档的旧地址。隐藏上级与子文档正文找不到原地址可以同时成立。
	request("PUT", "documents/2", `{"title":"父文档","content":"![](`+doc+`)","version":2}`, cookie, 200)
	request("PUT", "documents/2/permission", `{"permission":"hidden"}`, cookie, 200)
	checkVisibility(doc, "ancestorHidden", "removed")
	request("GET", doc, "", nil, 404)
	request("PUT", "documents/2/permission", `{"permission":"public"}`, cookie, 200)
	checkVisibility(doc, "public", "removed")
	// 只出现更长的文件引用时，不能为前缀相同的短地址签名或自动转换。
	for i, extra := range []string{"more", ".bak", "%20copy.png"} {
		request("PUT", "documents/4", fmt.Sprintf(`{"title":"孙文档","content":"![](%s%s)","version":%d}`, doc, extra, 3+i), cookie, 200)
		request("GET", doc, "", nil, 404)
		checkCopies(1, []string{doc}, copiedAsset{doc, other, true, "removed"})
	}
	request("PUT", "documents/4", `{"title":"孙文档","content":"![](`+doc+`)","version":6}`, cookie, 200)
	request("DELETE", "documents/4?expectedBookId=1", "", cookie, 204)
	for i := range copies {
		copies[i].SourceState = "deleted"
	}
	checkCopies(1, sources, copies...)
	checkCopies(target.ID, []string{doc}, copiedAsset{doc, independent, true, "deleted"})
	request("GET", doc, "", nil, 404)
	redirect(independent, nil, image)
	request("PUT", path, `{"title":"副本","content":"","version":2}`, cookie, 200)
	request("GET", independent, "", nil, 404)

	// 从已删除的来源恢复到空文档。仅预检不授权，确认保存后才可从新地址访问。
	missing := doc + ".lost"
	if n := checkCopies(target.ID, []string{doc, doc, missing, other},
		copiedAsset{doc, independent, true, "deleted"}, copiedAsset{other, independent, false, ""}); n != 1 {
		t.Fatalf("多吉云中应只有一个文件缺失，得到 %d", n)
	}
	request("GET", independent, "", nil, 404)
	request("PUT", path, `{"title":"副本","content":"![](`+independent+`)","version":3}`, cookie, 200)
	redirect(independent, nil, image)
	request("GET", doc, "", nil, 404)

	// 原文自己的资源、转引的资源和缺图都换成副本的地址，代码示例保留原样。
	withMissing := mixed + "\n![](" + missing + ")"
	marked := strings.Replace(withMissing, doc, independent, 1)
	for _, raw := range []string{independent, audio, video, file, missing} {
		marked = strings.Replace(marked, raw, "\x00"+raw+"\x00", 1)
	}
	example := "\n`" + doc + "`"
	marked += "\n[下载](\x00https://wiki.example.com" + strings.Replace(file, "_", "\\_", 1) + "\x00/download#file)" + example
	body, _ := json.Marshal(map[string]any{"version": 4, "title": "图文教程", "content": strings.ReplaceAll(marked, "\x00", "")})
	request("PUT", path, string(body), cookie, 200)
	duplicate := func(content string, status int) *httptest.ResponseRecorder {
		t.Helper()
		body, _ := json.Marshal(library.DuplicateDocument{Version: 5, Content: content})
		return request("POST", path+"/duplicate", string(body), cookie, status)
	}
	before := request("GET", "books/other?username=owner", "", cookie, 200).Body.String()
	duplicate(strings.Replace(marked, "\x00", "", 1), 422)
	if before != request("GET", "books/other?username=owner", "", cookie, 200).Body.String() {
		t.Fatal("资源标记不完整时不应留下副本")
	}
	var result library.DuplicateResult
	res := duplicate(marked, 201)
	if err := json.Unmarshal(res.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	newScope := fmt.Sprintf("/doc-%d/", result.Document.ID)
	want := strings.ReplaceAll(withMissing+"\n[下载]("+file+"/download#file)", "/doc-4/", newScope) + example
	if result.Document.Content != want {
		t.Fatalf("副本资源地址有误：%q，期望 %q", result.Document.Content, want)
	}
	request("DELETE", path+"?expectedBookId=2", "", cookie, 204)
	request("GET", strings.Replace(doc, "/doc-4/", newScope, 1), "", nil, 404)
	request("PUT", fmt.Sprintf("documents/%d/permission", result.Document.ID), `{"permission":"public"}`, cookie, 200)
	for i, src := range sources {
		redirect(strings.Replace(src, "/doc-4/", newScope, 1), nil, contents[i])
	}
	if len(store) != len(sources) {
		t.Fatal("复制和恢复资源不能重新上传云端文件")
	}
}
