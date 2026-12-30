package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"github.com/dingshaohuax/wiki/backend/internal/library"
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
	case req.Method == "GET" && strings.HasSuffix(req.URL.Query().Get("prefix"), "/assets/"):
		files := []string{}
		for key, data := range s.assetStore {
			if strings.HasPrefix(key, req.URL.Query().Get("prefix")) {
				files = append(files, fmt.Sprintf(`{"key":%q,"fsize":%d}`, key, len(data)))
			}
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

func checkCleanupStatus(t *testing.T, body, bucket string, enabled bool) {
	t.Helper()
	var status struct {
		Configured bool
		Settings   struct {
			Enabled      *bool
			Bucket, Time string
		}
		NextRun time.Time
	}
	if json.Unmarshal([]byte(body), &status) != nil || status.Configured != (bucket != "") ||
		status.Settings.Enabled == nil || *status.Settings.Enabled != enabled ||
		status.Settings.Bucket != bucket || status.Settings.Time != "03:00" {
		t.Fatalf("定时设置错误，预期空间 %q、开启 %t、北京时间 03:00，得到 %s", bucket, enabled, body)
	}
	if enabled && status.Configured {
		if status.NextRun.In(time.FixedZone("UTC+8", 8*60*60)).Format("15:04:05") != "03:00:00" {
			t.Fatalf("下次运行时间应为北京时间 03:00：%s", body)
		}
	} else if strings.Contains(body, `"nextRun"`) {
		t.Fatalf("未配置存储或已关闭时不应显示下次执行时间：%s", body)
	}
}

func checkUnconfiguredCleanup(t *testing.T, cookie *http.Cookie,
	request func(string, string, string, *http.Cookie, int) *httptest.ResponseRecorder) {
	t.Helper()
	checkCleanupStatus(t, request("GET", "admin/cleanup", "", cookie, 200).Body.String(), "", true)
	request("POST", "admin/cleanup/scan", "", cookie, 503)
	request("PUT", "admin/cleanup", `{"enabled":true}`, cookie, 503)
}

func checkCleanup(t *testing.T, db *gorm.DB, cookie *http.Cookie,
	request func(string, string, string, *http.Cookie, int) *httptest.ResponseRecorder) {
	t.Helper()
	const path = "admin/cleanup"
	const old = assetHash + "_20000101-000000_"
	const doc, book, category, cached = old + "私密图.png", old + "手册封面.png", old + "分类封面.png", old + "缓存.png"
	const block = old + "块内图片.png"
	const abandoned, reused, other = old + "失效附件.pdf", "QxztaRaiohoVbjhwGv5Vuw_20000101-000000_复用.png", old + "未选择.png"
	store := &cleanupStore{assetStore: assetStore{"users/1/assets/README": "ignore", "other/" + abandoned: "ignore"}}
	for _, name := range []string{doc, book, category, cached, block, abandoned, reused, other} {
		store.assetStore["users/1/assets/"+name] = "file"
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
	exec(`UPDATE documents SET visible = false, view_pwd = 'protected', content = ?, html = ? WHERE id = 1`,
		"![](/api/assets/doc-42/"+dogecloud.EscapeName(doc)+")", "<img src='/users/1/assets/"+dogecloud.EscapeName(cached)+"'>")
	exec(`INSERT INTO document_blocks(id, document_id, content) VALUES ('11111111-1111-4111-8111-111111111111', 1, ?)`,
		"![](/api/assets/doc-1/"+dogecloud.EscapeName(block)+")")
	exec(`UPDATE books SET cover = ? WHERE id = 1`, "/api/assets/book-cover/1-ABC."+dogecloud.EscapeName(book))
	exec(`UPDATE categories SET cover = ? WHERE id = 1`, "/api/assets/category-cover/1-ABC."+dogecloud.EscapeName(category))
	get := func() string { return request("GET", path, "", cookie, 200).Body.String() }
	checkEnabled := func(want bool) {
		t.Helper()
		checkCleanupStatus(t, get(), "wiki", want)
		var saved bool
		if err := db.Raw("SELECT asset_cleanup_enabled FROM site_settings WHERE singleton").Row().Scan(&saved); err != nil || saved != want {
			t.Fatalf("站点设置中清理开关应为 %t，实际为 %t，错误 %v", want, saved, err)
		}
	}
	checkEnabled(true)
	request("PUT", path, `{"enabled":false}`, cookie, 200)
	checkEnabled(false)
	if err := library.Init(db, testSchema); err != nil {
		t.Fatal(err)
	}
	checkEnabled(false)
	request("PUT", "site-settings", `{"name":"站点","brand":"导航","icon":"","allowRegistration":false,"requireApproval":true}`, cookie, 200)
	checkEnabled(false)
	request("PUT", path, `{"enabled":true,"bucket":"wiki","time":"04:30"}`, cookie, 422)
	request("PUT", path, `{"enabled":true}`, cookie, 409)
	request("PUT", path, `{"enabled":true,"bucket":"different"}`, cookie, 409)
	checkEnabled(false)
	request("PUT", path, `{"enabled":true,"bucket":"wiki"}`, cookie, 200)
	checkEnabled(true)
	var scan struct {
		Bucket                  string
		Total, TotalBytes, Used int
		Candidates              []struct{ Name string }
	}
	res := request("POST", path+"/scan", "", cookie, 200)
	if json.Unmarshal(res.Body.Bytes(), &scan) != nil || scan.Bucket != "wiki" || scan.Total != 10 || scan.TotalBytes != 40 ||
		scan.Used != 7 || len(scan.Candidates) != 3 || len(store.deleted) != 0 {
		t.Fatalf("扫描结果错误：%s", res.Body)
	}
	for _, name := range []string{abandoned, reused, other} {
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
	// 查重命中的旧文件仍可删除，刚上传的文件和已保存到正文的新引用必须跳过。
	hit := request("GET", "documents/import/assets?hash=QxztaRaiohoVbjhwGv5Vuw", "", cookie, 200)
	if !strings.Contains(hit.Body.String(), "/api/assets/import/"+dogecloud.EscapeName(reused)) {
		t.Fatalf("旧文件未命中查重：%s", hit.Body)
	}
	exec(`UPDATE documents SET content = ? WHERE id = 2`, "![](/api/assets/doc-2/"+dogecloud.EscapeName(later)+")")
	names, _ := json.Marshal([]string{abandoned, doc, book, category, cached, block, recent, reused, later, old + "missing.png"})
	res = request("POST", path+"/run", `{"bucket":"wiki","names":`+string(names)+`}`, cookie, 200)
	want := []string{"users/1/assets/" + abandoned, "users/1/assets/" + reused}
	slices.Sort(want)
	slices.Sort(store.deleted)
	if !slices.Equal(store.deleted, want) || !strings.Contains(res.Body.String(), `"skipped":8`) ||
		!strings.Contains(get(), `"freedBytes":8`) || !strings.Contains(get(), `"deleted":2`) {
		t.Fatalf("实际删除 %v，返回 %s", store.deleted, res.Body)
	}
	store.fail = true
	request("POST", path+"/run", fmt.Sprintf(`{"bucket":"wiki","names":[%q]}`, other), cookie, 200)
	if status := get(); !strings.Contains(status, `"failed":1`) || !strings.Contains(status, `"freedBytes":0`) || !strings.Contains(status, `"error"`) {
		t.Fatalf("未记录删除失败：%s", status)
	}
	public := request("GET", "site-settings", "", nil, 200).Body.String()
	for _, field := range []string{"cleanup", "bucket", "nextrun", "lastrun"} {
		if strings.Contains(strings.ToLower(public), field) {
			t.Fatalf("公开站点设置不应包含清理配置或运行记录：%s", public)
		}
	}
	request("PUT", path, `{"enabled":false}`, cookie, 200)
	checkEnabled(false)
}
