package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
)

// 原文件 "{}" 的 SHA-256 前 16 字节。
const assetHash = "RBNvo1WzZ4oRRq0W9-hkng"

// 只允许每个指纹上传一次，CDN 回读必须带签名。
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
		if !strings.HasPrefix(key, "wiki/assets/") || len(key) < len("wiki/assets/")+22 {
			return nil, fmt.Errorf("无效的存储路径 %s", key)
		}
		for existing := range s {
			if strings.HasPrefix(existing, key[:len("wiki/assets/")+22]) {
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
	}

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
	request("PUT", "documents/1", `{"title":"文档","content":"[配置](`+first+` \"attachment\")","version":2}`, cookie, 200)
	redirect(first, nil, "{}")
	request("GET", strings.TrimSuffix(first, ".json"), "", nil, 404)

	// 旧版链接对整个对象名编码，仍需按原文中的链接鉴权并指向同一个 CDN 对象。
	name, err := url.PathUnescape(strings.TrimPrefix(first, docPrefix))
	if err != nil {
		t.Fatal(err)
	}
	legacy := docPrefix + base64.RawURLEncoding.EncodeToString([]byte(name))
	request("PUT", "documents/1", `{"title":"文档","content":"[配置](`+legacy+`)","version":3}`, cookie, 200)
	redirect(legacy, nil, "{}")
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

	request("PUT", "documents/4", `{"title":"孙文档","content":"![](`+doc+`)","version":1}`, cookie, 200)
	redirect(doc, nil, image)
	request("GET", strings.Replace(doc, "/doc-4/", "/doc-1/", 1), "", nil, 404)
	// 相同图片在两篇文档中同时引用，其中一篇隐藏时只能访问另一篇的链接。
	other := assetURL(request("GET", "documents/1/assets?hash="+pngHash, "", cookie, 200), "doc-1")
	request("PUT", "documents/1", `{"title":"文档","content":"![](`+other+`)","version":4}`, cookie, 200)
	request("PUT", "documents/4/visibility", `{"visible":false}`, cookie, 200)
	request("GET", doc, "", nil, 404)
	redirect(other, nil, image)
	request("PUT", "documents/4/visibility", `{"visible":true}`, cookie, 200)
	redirect(doc, nil, image)
	request("PUT", "documents/2/visibility", `{"visible":false}`, cookie, 200)
	request("GET", doc, "", nil, 404)
	redirect(doc, cookie, image)
	redirect(other, nil, image)
	request("PUT", "documents/2/visibility", `{"visible":true}`, cookie, 200)

	setBook := func(visible bool) {
		request("PUT", "books/1", fmt.Sprintf(`{"categoryId":1,"path":"public","title":"手册","cover":%q,"description":"","position":0,"visible":%t}`, book, visible), cookie, 200)
	}
	setBook(false)
	request("GET", book, "", nil, 404)
	request("GET", doc, "", nil, 404)
	redirect(book, cookie, image)
	setBook(true)
	redirect(book, nil, image)
	request("GET", copyBook, "", nil, 404)
	redirect(doc, nil, image)
	request("PUT", "documents/4", `{"title":"孙文档","content":"","version":2}`, cookie, 200)
	request("GET", doc, "", nil, 404)
	// 只出现更长的文件引用时，不能为前缀相同的短地址签名。
	for i, extra := range []string{"more", ".bak", "%20copy.png"} {
		request("PUT", "documents/4", fmt.Sprintf(`{"title":"孙文档","content":"![](%s%s)","version":%d}`, doc, extra, 3+i), cookie, 200)
		request("GET", doc, "", nil, 404)
	}
}
