package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"github.com/jackc/pgx/v5"
)

func mockStorage(t *testing.T, store http.RoundTripper) {
	t.Helper()
	t.Setenv("DOGECLOUD_ACCESS_KEY", "test")
	t.Setenv("DOGECLOUD_SECRET_KEY", "test")
	t.Setenv("DOGECLOUD_BUCKET", "wiki")
	t.Setenv("DOGECLOUD_PUBLIC_URL", "https://cdn.example.com")
	t.Setenv("DOGECLOUD_CDN_AUTH_KEY", "test")
	previous := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = previous })
	http.DefaultTransport = store
}

func TestAccountStorage(t *testing.T) {
	tx := testSite(t)
	if err := tx.Exec(`INSERT INTO users (email, username, session_version) VALUES ('writer@example.com', 'writer', 'version')`).Error; err != nil {
		t.Fatal(err)
	}
	const old = "QxztaRaiohoVbjhwGv5Vuw_20000101-000000_old.txt"
	const private = assetHash + "_20000101-000000_admin.json"
	store := &cleanupStore{assetStore: assetStore{
		"users/1/assets/" + private: "{}",
		"users/2/assets/" + old:     strings.Repeat("a", 999_998),
	}}
	mockStorage(t, store)
	handler, _ := newHandler(tx, testAuth(t, tx), nil)
	request := testRequests(t, &handler)
	admin := loginWithCode(t, request)
	member := loginAs(t, request, "writer@example.com")
	const storage = "account/storage"
	const cleanup = storage + "/cleanup"
	const siteLimit = "admin/storage-limit"
	const memberLimit = "admin/users/2/storage-limit"
	const memberUsage = "admin/users/2/storage"
	request("GET", storage, "", nil, 401)
	request("POST", cleanup, "", nil, 401)
	request("GET", memberUsage, "", member, 403)
	request("PUT", memberLimit, `{"limitMB":1000}`, member, 403)
	request("PUT", siteLimit, `{"limitMB":1000}`, member, 403)
	request("PUT", memberLimit, `{"limitMB":-1}`, admin, 422)
	request("PUT", siteLimit, `{"limitMB":0}`, admin, 422)

	check := func(path string, session *http.Cookie, used, limit int) {
		t.Helper()
		res := request("GET", path, "", session, 200)
		var usage struct {
			Configured            bool
			UsedBytes, LimitBytes int
		}
		if json.Unmarshal(res.Body.Bytes(), &usage) != nil || !usage.Configured ||
			usage.UsedBytes != used || usage.LimitBytes != limit || strings.Contains(res.Body.String(), old) {
			t.Fatalf("%s 预期已用 %d、上限 %d，不含文件名，得到 %s", path, used, limit, res.Body)
		}
	}
	check(storage, admin, 2, 0)
	check(storage, member, 999_998, 100_000_000)
	request("PUT", memberLimit, `{"limitMB":1}`, admin, 204)
	request("PUT", siteLimit, `{"limitMB":2}`, admin, 204)
	check(memberUsage, admin, 999_998, 1_000_000)
	users := request("GET", "admin/users", "", admin, 200).Body.String()
	if !strings.Contains(users, `"defaultLimitMB":2`) || !strings.Contains(users, `"storageLimitMB":1`) {
		t.Fatalf("用户列表缺少站点默认值或成员配额：%s", users)
	}

	// 只剩 2 字节，允许恰好用满，拒绝多出的 1 字节。
	const upload = "documents/import/assets?filename=item.json"
	checkQuota := func(path, data string, remaining int) {
		t.Helper()
		res := request("POST", path, data, member, 409)
		var problem struct {
			Status         int
			Code, Detail   string
			RemainingBytes *int
			RequiredBytes  int
		}
		if json.Unmarshal(res.Body.Bytes(), &problem) != nil || problem.Status != http.StatusConflict ||
			problem.Code != "storage_quota_exceeded" || !strings.Contains(problem.Detail, "个人存储空间不足") ||
			problem.RemainingBytes == nil || *problem.RemainingBytes != remaining || problem.RequiredBytes != len(data) {
			t.Fatalf("预期配额提示剩余 %d 字节、本次上传 %d 字节，得到 %s", remaining, len(data), res.Body)
		}
	}
	checkQuota(upload, "文", 2)
	var file struct{ URL string }
	res := request("POST", upload, "{}", member, 201)
	if json.Unmarshal(res.Body.Bytes(), &file) != nil || !strings.HasPrefix(file.URL, "/api/assets/import/") {
		t.Fatalf("导入附件地址错误：%s", res.Body)
	}
	recent := strings.TrimPrefix(file.URL, "/api/assets/import/")
	check(storage, member, 1_000_000, 1_000_000)
	checkQuota(upload, "1", 0)
	// 恢复默认可继续上传，调低配额后仍可复用已有文件和写正文。
	request("PUT", memberLimit, `{"limitMB":0}`, admin, 204)
	check(storage, member, 1_000_000, 2_000_000)
	request("POST", upload, "1", member, 201)
	request("PUT", siteLimit, `{"limitMB":1}`, admin, 204)
	request("POST", upload, "{}", member, 201)
	checkQuota(upload, "2", 0)
	checkQuota("assets/profile-avatar?filename=face.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>`, 0)
	check(storage, member, 1_000_001, 1_000_000)

	var details struct {
		CleanupEnabled     bool
		CleanupTime, Scope string
		Candidates         []struct {
			Name string
			Size int
		}
	}
	res = request("GET", storage+"?details=true", "", member, 200)
	if json.Unmarshal(res.Body.Bytes(), &details) != nil || !details.CleanupEnabled || details.CleanupTime != "03:00" ||
		details.Scope == "" || len(details.Candidates) != 1 || details.Candidates[0].Name != old ||
		details.Candidates[0].Size != 999_998 || strings.Contains(res.Body.String(), private) {
		t.Fatalf("应仅列出本人超过保护期的未引用附件：%s", res.Body)
	}
	request("PUT", "admin/cleanup", `{"enabled":false}`, admin, 200)
	if !strings.Contains(request("GET", storage, "", member, 200).Body.String(), `"cleanupEnabled":false`) {
		t.Fatal("个人空间未同步站点的定时清理开关")
	}
	// 扫描后保存的新引用、上传未满 24 小时的文件和其他目录的文件都应保留。
	request("POST", "documents", `{"title":"引用","content":"![](/api/assets/doc-1/`+old+`)"}`, member, 201)
	selection := fmt.Sprintf(`{"scope":%q,"names":[%q,%q,%q]}`, details.Scope, old, recent, private)
	res = request("POST", cleanup, strings.Replace(selection, details.Scope, "stale", 1), member, 409)
	if strings.Contains(res.Body.String(), "storage_quota_exceeded") {
		t.Fatalf("清理冲突不应提示上传超额：%s", res.Body)
	}
	request("POST", cleanup, selection, member, 200)
	if len(store.deleted) != 0 {
		t.Fatalf("不应删除任何文件，实际删除 %v", store.deleted)
	}
	request("PUT", "documents/1", `{"title":"引用","content":"保留正文","version":1}`, member, 200)
	res = request("POST", cleanup, selection, member, 200)
	var run struct{ Deleted, FreedBytes, Skipped int }
	if json.Unmarshal(res.Body.Bytes(), &run) != nil || run.Deleted != 1 || run.FreedBytes != 999_998 ||
		run.Skipped != 2 || !slices.Equal(store.deleted, []string{"users/2/assets/" + old}) {
		t.Fatalf("个人清理错误：%s，已删除 %v", res.Body, store.deleted)
	}
	check(storage, member, 3, 1_000_000)
	if !strings.Contains(request("GET", storage+"?details=true", "", member, 200).Body.String(), `"candidates":[]`) {
		t.Fatal("没有可清理文件时应返回空列表")
	}
	request("POST", "documents/1/assets?filename=new.json", "2", member, 201)
}

type delayedStore struct {
	mu sync.Mutex
	cleanupStore
}

func (s *delayedStore) RoundTrip(req *http.Request) (*http.Response, error) {
	// 模拟文件已通过配额检查但尚未写入对象存储的窗口。
	if req.Method == http.MethodPut {
		time.Sleep(50 * time.Millisecond)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cleanupStore.RoundTrip(req)
}

func TestConcurrentStorageLimit(t *testing.T) {
	db := testPool(t)
	if err := library.Init(db, testSchema); err != nil {
		t.Fatal(err)
	}
	defer db.Exec("DROP SCHEMA " + pgx.Identifier{testSchema}.Sanitize() + " CASCADE")
	if err := db.Exec(`INSERT INTO users (id, is_admin, username, email, session_version) VALUES
		(1, true, 'owner', 'admin@example.com', 'a'), (2, false, 'writer', 'writer@example.com', 'b');
		UPDATE site_settings SET default_limit_mb = 1`).Error; err != nil {
		t.Fatal(err)
	}
	t.Setenv("AUTH_LOG_CODE", "true")
	t.Setenv("REDIS_ADDR", "")
	mockStorage(t, &delayedStore{cleanupStore: cleanupStore{assetStore: assetStore{}}})
	handler, _ := newHandler(db, testAuth(t, db), nil)
	member := loginAs(t, testRequests(t, &handler), "writer@example.com")
	status := make(chan int, 2)
	for _, text := range []string{"a", "b"} {
		go func() {
			req := httptest.NewRequest("POST", "/api/documents/import/assets?filename=file.txt", strings.NewReader(strings.Repeat(text, 600_000)))
			req.Header.Set("Content-Type", "text/plain")
			req.AddCookie(member)
			res := httptest.NewRecorder()
			handler.ServeHTTP(res, req)
			status <- res.Code
		}()
	}
	codes := []int{<-status, <-status}
	slices.Sort(codes)
	if !slices.Equal(codes, []int{201, 409}) {
		t.Fatalf("并发上传仅能写入一个文件，得到 %v", codes)
	}
}
