package artalk

import (
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestStatsBeyondLatestPages(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		q := r.URL.Query()
		if r.Method != "GET" || q.Get("site_name") != "Wiki" || r.Header.Get("Authorization") != "" {
			t.Errorf("统计应匿名读取当前站点：%s %s", r.Method, r.URL)
		}
		switch r.URL.Path {
		case "/api/v2/stats/latest_pages":
			pages := make([]page, 100)
			pages[0] = page{Key: "/doc/3", Site: "Wiki", Likes: 5}
			pages[1] = page{Key: "/guestbook", Site: "Wiki", Likes: 99}
			pages[2] = page{Key: "/doc/1", Site: "Other", Likes: 99}
			json.NewEncoder(w).Encode(map[string]any{"data": pages})
		case "/api/v2/stats/page_comment":
			if q.Get("page_keys") != "/doc/3" {
				t.Errorf("批量查询不应包含无关页面：%s", r.URL)
			}
			io.WriteString(w, `{"data":{"/doc/3":4}}`)
		case "/api/v2/comments":
			if q.Get("limit") != "0" || q.Get("flat_mode") != "true" || q.Get("page_key") != "/doc/1" {
				t.Errorf("旧文档补查参数错误：%s", r.URL)
			}
			io.WriteString(w, `{"count":10,"roots_count":8,"page":{"site_name":"Wiki","key":"/doc/1","vote_up":7}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	client := New(server.URL, "Wiki", "admin", "admin@example.org", "secret")
	want := map[string]Counts{"/doc/1": {Comments: 10, Likes: 7}, "/doc/3": {Comments: 4, Likes: 5}}
	for range 2 {
		if got := client.Stats(t.Context(), []string{"/doc/1", "/doc/3"}); !maps.Equal(got, want) {
			t.Fatalf("互动统计 = %v，期望 %v", got, want)
		}
	}
	if calls.Load() != 3 {
		t.Fatalf("命中缓存后又发起了请求，共 %d 次", calls.Load())
	}
}

func TestStatsUnavailable(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	defer server.Close()
	for _, client := range []*Client{nil, New(server.URL, "Wiki", "", "", "")} {
		if client.CanManage() || client.Stats(t.Context(), []string{"/doc/1"}) != nil {
			t.Fatal("评论服务未配置或不可用时应返回空统计，且无凭据时不能管理评论")
		}
	}
}
