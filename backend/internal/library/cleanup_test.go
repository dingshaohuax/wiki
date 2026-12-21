package library

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"github.com/dingshaohuax/wiki/backend/internal/platform/database"
)

func TestNextCleanup(t *testing.T) {
	// UTC 19:00 是次日北京时间 03:00。到点启动从下一天开始。
	at := time.Date(2026, 12, 30, 19, 0, 0, 0, time.UTC)
	if next := nextCleanup(at.Add(-time.Second)); !next.Equal(at) {
		t.Fatalf("应当在北京时间 03:00 执行，实际 %s", next)
	}
	if next := nextCleanup(at); next.Format(time.RFC3339) != "2027-01-01T03:00:00+08:00" {
		t.Fatalf("已过执行时间应跨天，实际 %s", next)
	}
}

type cleanupTransport func(*http.Request) (*http.Response, error)

func (f cleanupTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestScheduledCleanup(t *testing.T) {
	dsn := os.Getenv("TEST_PGSQL_PARAMS")
	if dsn == "" {
		t.Skip("未配置 TEST_PGSQL_PARAMS")
	}
	t.Setenv("PGSQL_PARAMS", dsn)
	db, closeDB, err := database.OpenPostgres()
	if err != nil {
		t.Fatal(err)
	}
	defer closeDB()
	tx := db.Begin()
	defer tx.Rollback()
	if err := Init(tx, "cleanup_test_"+rand.Text()); err != nil {
		t.Fatal(err)
	}
	if err := tx.Exec("INSERT INTO users (id, is_admin, email, username) VALUES (1, true, 'admin@example.com', 'owner')").Error; err != nil {
		t.Fatal(err)
	}
	t.Setenv("DOGECLOUD_ACCESS_KEY", "test")
	t.Setenv("DOGECLOUD_SECRET_KEY", "test")
	t.Setenv("DOGECLOUD_BUCKET", "wiki")
	t.Setenv("DOGECLOUD_PUBLIC_URL", "https://cdn.example.com")
	t.Setenv("DOGECLOUD_CDN_AUTH_KEY", "test")
	client := dogecloud.FromEnv()
	previous := http.DefaultTransport
	defer func() { http.DefaultTransport = previous }()
	lists := 0
	var batches []int
	// 同一秒上传的文件，已用于封面、站点图标和个人横幅的对象都应保留。
	prefix := "RBNvo1WzZ4oRRq0W9-hkng_20000101-000000_"
	cover, icon, banner := prefix+"0.png", prefix+"1.png", prefix+"2.png"
	if err := tx.Exec("INSERT INTO categories (user_id, name, cover) VALUES (1, ?, ?)", "分类", "/api/assets/category-cover/1-ABC."+cover).Error; err != nil {
		t.Fatal(err)
	}
	if err := tx.Exec("UPDATE site_settings SET icon = ?", coverLink(siteIcon, icon, 1)).Error; err != nil {
		t.Fatal(err)
	}
	if err := tx.Exec("UPDATE users SET banner = ? WHERE id = 1", coverLink(profileBanner, banner, 1)).Error; err != nil {
		t.Fatal(err)
	}
	http.DefaultTransport = cleanupTransport(func(req *http.Request) (*http.Response, error) {
		answer := `{"code":200}`
		switch req.URL.Path {
		case "/oss/file/list.json":
			lists++
			files := make([]string, 104)
			for i := range files {
				files[i] = fmt.Sprintf(`{"key":"users/1/assets/%s%d.png","fsize":42}`, prefix, i)
			}
			answer = `{"code":200,"data":{"files":[` + strings.Join(files, ",") + `]}}`
		case "/oss/file/delete.json":
			var keys []string
			if err := json.NewDecoder(req.Body).Decode(&keys); err != nil {
				t.Fatal(err)
			}
			for _, name := range []string{cover, icon, banner} {
				if slices.Contains(keys, "users/1/assets/"+name) {
					t.Fatalf("不应删除已使用的图片 %s", name)
				}
			}
			batches = append(batches, len(keys))
		default:
			t.Fatalf("意外请求 %s", req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(answer))}, nil
	})
	c := &AssetCleanup{db: tx, storage: client}
	initial, err := c.status(tx)
	if err != nil || !initial.Settings.Enabled || initial.NextRun == nil || initial.LastRun != nil {
		t.Fatalf("定时清理应默认开启：%+v，%v", initial, err)
	}
	state, err := c.run(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	run := state.LastRun
	if run == nil || !run.Scheduled || run.Deleted != 101 || run.FreedBytes != 101*42 ||
		state.NextRun == nil || !state.NextRun.After(run.At) || !slices.Equal(batches, []int{100, 1}) {
		t.Fatalf("计划执行有误：%+v 批次 %v", run, batches)
	}
	if err := tx.Exec("UPDATE site_settings SET asset_cleanup_enabled = false WHERE singleton").Error; err != nil {
		t.Fatal(err)
	}
	state, err = c.run(t.Context(), nil)
	if err != nil || lists != 1 || state.NextRun != nil || state.LastRun != run {
		t.Fatalf("关闭后不应再次列举文件或覆盖结果：%+v，%v", state, err)
	}
	restarted := &AssetCleanup{db: tx, storage: client}
	state, err = restarted.status(tx)
	if err != nil || state.Settings.Enabled || state.LastRun != nil {
		t.Fatalf("重启后应保持关闭、清空执行结果：%+v，%v", state, err)
	}
}
