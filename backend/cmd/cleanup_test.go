package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"gorm.io/gorm"
)

type cleanupStore struct {
	assetStore
	deleted []string
	fail    bool
}

func (s *cleanupStore) RoundTrip(req *http.Request) (*http.Response, error) {
	response := `{"code":200}`
	switch {
	case req.Method == "GET" && req.URL.Query().Get("prefix") == "wiki/assets/":
		files := []string{}
		for key, data := range s.assetStore {
			files = append(files, fmt.Sprintf(`{"key":%q,"fsize":%d}`, key, len(data)))
		}
		response = `{"code":200,"data":{"files":[` + strings.Join(files, ",") + `]}}`
	case req.Method == "POST" && req.URL.Path == "/oss/file/delete.json":
		var keys []string
		if err := json.NewDecoder(req.Body).Decode(&keys); err != nil {
			return nil, err
		}
		if s.fail {
			response = `{"code":403}`
		} else {
			for _, key := range keys {
				delete(s.assetStore, key)
				s.deleted = append(s.deleted, key)
			}
		}
	default:
		return s.assetStore.RoundTrip(req)
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(response))}, nil
}

func checkCleanup(t *testing.T, db *gorm.DB, cookie *http.Cookie,
	request func(string, string, string, *http.Cookie, int) *httptest.ResponseRecorder) {
	t.Helper()
	const path = "admin/cleanup"
	const old = assetHash + "_20000101-000000_"
	const doc, book, category, cached = old + "私密图.png", old + "封面.png", old + "旧封面.png", old + "缓存.png"
	const abandoned, reused, other = old + "失效附件.pdf", "QxztaRaiohoVbjhwGv5Vuw_20000101-000000_复用.png", old + "未选择.png"
	store := &cleanupStore{assetStore: assetStore{"wiki/assets/README": "ignore", "other/" + abandoned: "ignore"}}
	for _, name := range []string{doc, book, category, cached, abandoned, reused, other} {
		store.assetStore["wiki/assets/"+name] = "file"
	}
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()
	http.DefaultTransport = store
	upload := func(filename, content string) string {
		t.Helper()
		res := request("POST", "documents/2/assets?filename="+filename, content, cookie, 201)
		var asset struct{ URL string }
		if json.Unmarshal(res.Body.Bytes(), &asset) != nil || !strings.HasPrefix(asset.URL, "/api/assets/doc-2/") {
			t.Fatalf("上传失败：%s", res.Body)
		}
		return strings.TrimPrefix(asset.URL, "/api/assets/doc-2/")
	}
	recent := upload("recent.txt", "abcd")
	later := upload("later.txt", "efgh")
	exec := func(sql string, args ...any) {
		t.Helper()
		if err := db.Exec(sql, args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	exec(`UPDATE wiki_documents SET visible = false, view_pwd = 'protected', content = ?, html = ? WHERE id = 1`,
		"![](/api/assets/doc-42/"+dogecloud.EscapeName(doc)+")", "<img src='/wiki/assets/"+dogecloud.EscapeName(cached)+"'>")
	exec(`UPDATE wiki_books SET cover = ? WHERE id = 1`, "/api/assets/book-cover/ABC."+dogecloud.EscapeName(book))
	exec(`UPDATE wiki_categories SET cover = ? WHERE id = 1`, "/api/assets/category-cover/ABC."+base64.RawURLEncoding.EncodeToString([]byte(category)))
	get := func() string { return request("GET", path, "", cookie, 200).Body.String() }
	if initial := get(); !strings.Contains(initial, `"enabled":false`) || strings.Contains(initial, "nextRun") {
		t.Fatalf("默认应关闭：%s", initial)
	}
	request("PUT", path, `{"enabled":true,"bucket":"wiki","time":"25:00"}`, cookie, 422)
	request("PUT", path, `{"enabled":true,"bucket":"wiki","time":"04:30"}`, cookie, 200)
	if saved := get(); !strings.Contains(saved, `"time":"04:30"`) || !strings.Contains(saved, "nextRun") || !strings.Contains(saved, `"bucket":"wiki"`) {
		t.Fatalf("未保存定时设置或空间名：%s", saved)
	}
	var scan struct {
		Bucket                  string
		Total, TotalBytes, Used int
		Candidates              []struct{ Name string }
	}
	res := request("POST", path+"/scan", "", cookie, 200)
	if json.Unmarshal(res.Body.Bytes(), &scan) != nil || scan.Bucket != "wiki" || scan.Total != 9 || scan.TotalBytes != 36 ||
		scan.Used != 4 || len(scan.Candidates) != 5 || len(store.deleted) != 0 {
		t.Fatalf("扫描结果错误：%s", res.Body)
	}
	for _, name := range []string{recent, later, abandoned, reused, other} {
		if !slices.Contains(scan.Candidates, struct{ Name string }{name}) {
			t.Fatalf("扫描应列出未引用的对象 %q", name)
		}
	}
	tooMany := make([]string, 101)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf("%s%d.txt", old, i)
	}
	for _, invalid := range [][]string{{}, {"../other"}, {abandoned, abandoned}, tooMany} {
		names, _ := json.Marshal(invalid)
		request("POST", path+"/run", `{"bucket":"wiki","names":`+string(names)+`}`, cookie, 422)
	}
	request("POST", path+"/run", fmt.Sprintf(`{"bucket":"different","names":[%q]}`, abandoned), cookie, 409)
	request("PUT", path, `{"bucket":"different","enabled":true,"time":"04:30"}`, cookie, 409)
	// 预览后只查重命中的旧文件和刚上传的文件仍可删除，已保存到正文的新引用必须跳过。
	hit := request("GET", "documents/import/assets?hash=QxztaRaiohoVbjhwGv5Vuw", "", cookie, 200)
	if !strings.Contains(hit.Body.String(), "/api/assets/import/"+dogecloud.EscapeName(reused)) {
		t.Fatalf("旧文件未命中查重：%s", hit.Body)
	}
	exec(`UPDATE wiki_documents SET content = ? WHERE id = 2`, "![](/api/assets/doc-2/"+dogecloud.EscapeName(later)+")")
	names, _ := json.Marshal([]string{abandoned, doc, book, category, cached, recent, reused, later, old + "missing.png"})
	res = request("POST", path+"/run", `{"bucket":"wiki","names":`+string(names)+`}`, cookie, 200)
	want := []string{"wiki/assets/" + abandoned, "wiki/assets/" + recent, "wiki/assets/" + reused}
	slices.Sort(want)
	slices.Sort(store.deleted)
	if !slices.Equal(store.deleted, want) || !strings.Contains(res.Body.String(), `"skipped":6`) ||
		!strings.Contains(get(), `"freedBytes":12`) || !strings.Contains(get(), `"deleted":3`) {
		t.Fatalf("实际删除 %v，返回 %s", store.deleted, res.Body)
	}
	store.fail = true
	request("POST", path+"/run", fmt.Sprintf(`{"bucket":"wiki","names":[%q]}`, other), cookie, 200)
	if status := get(); !strings.Contains(status, `"failed":1`) || !strings.Contains(status, `"freedBytes":0`) || !strings.Contains(status, `"error"`) {
		t.Fatalf("未记录删除失败：%s", status)
	}
	request("PUT", path, `{"enabled":false,"time":"04:30"}`, cookie, 200)
	if strings.Contains(get(), "nextRun") {
		t.Fatal("关闭后仍有下次运行时间")
	}
}
