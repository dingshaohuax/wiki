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
	s := cleanupSettings{Time: "03:15"}
	// UTC 19:15 是次日北京时间 03:15。到点保存的计划从下一天开始。
	at := time.Date(2026, 12, 30, 19, 15, 0, 0, time.UTC)
	if s.next(at) != nil {
		t.Fatal("未启用时不应安排下次清理")
	}
	s.Enabled = true
	if next := s.next(at.Add(-time.Second)); !next.Equal(at) {
		t.Fatalf("应当在北京时间 03:15 执行，实际 %s", next)
	}
	if next := s.next(at); next.Format(time.RFC3339) != "2027-01-01T03:15:00+08:00" {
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
	schema := "cleanup_test_" + rand.Text()
	if err := tx.Exec("CREATE SCHEMA " + schema + "; SET LOCAL search_path TO " + schema).Error; err != nil {
		t.Fatal(err)
	}
	if err := Init(tx); err != nil {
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
	// 同一秒上传的文件，只有已保存为封面的对象应被保留。
	prefix := "RBNvo1WzZ4oRRq0W9-hkng_" + time.Now().In(cleanupZone).Format("20060102-150405") + "_"
	cover := prefix + "0.png"
	if err := tx.Exec("INSERT INTO wiki_categories (name, cover) VALUES (?, ?)", "分类", "/api/assets/category-cover/ABC."+cover).Error; err != nil {
		t.Fatal(err)
	}
	http.DefaultTransport = cleanupTransport(func(req *http.Request) (*http.Response, error) {
		answer := `{"code":200}`
		switch req.URL.Path {
		case "/oss/file/list.json":
			lists++
			files := make([]string, 102)
			for i := range files {
				files[i] = fmt.Sprintf(`{"key":"wiki/assets/%s%d.png","fsize":42}`, prefix, i)
			}
			answer = `{"code":200,"data":{"files":[` + strings.Join(files, ",") + `]}}`
		case "/oss/file/delete.json":
			var keys []string
			if err := json.NewDecoder(req.Body).Decode(&keys); err != nil {
				t.Fatal(err)
			}
			if slices.Contains(keys, "wiki/assets/"+cover) {
				t.Fatal("已引用的新封面不应删除")
			}
			batches = append(batches, len(keys))
		default:
			t.Fatalf("意外请求 %s", req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(answer))}, nil
	})
	tick := func() cleanupState {
		t.Helper()
		state, err := runCleanup(t.Context(), tx, client, nil)
		if err != nil {
			t.Fatal(err)
		}
		return state
	}
	due := func(bucket string) {
		t.Helper()
		if err := tx.Exec("UPDATE wiki_asset_cleanup SET bucket = ?, next_run = now() - interval '3 days'", bucket).Error; err != nil {
			t.Fatal(err)
		}
	}
	tick()
	if lists != 0 {
		t.Fatal("默认关闭时不应请求存储")
	}
	due("wiki")
	state := tick()
	run := state.LastRun
	if run == nil || !run.Scheduled || run.Deleted != 101 || run.FreedBytes != 101*42 ||
		state.NextRun == nil || !state.NextRun.After(run.At) || !slices.Equal(batches, []int{100, 1}) {
		t.Fatalf("计划执行有误：%+v 批次 %v", run, batches)
	}
	tick()
	if lists != 1 {
		t.Fatal("错过多天的定时任务只应执行一次")
	}
	due("another")
	state = tick()
	if lists != 1 || state.NextRun != nil || state.LastRun == nil || state.LastRun.Error == "" {
		t.Fatalf("切换空间未关闭计划：%+v", state)
	}
}
