package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"gorm.io/gorm"
)

func rankingServer(t *testing.T) *httptest.Server {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.Method != "GET" || q.Get("site_name") != "Team Notes" || r.Header.Get("Authorization") != "" {
			t.Errorf("应匿名查询指定站点的统计：%s %s", r.Method, r.URL)
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v2/stats/latest_pages":
			if q.Get("limit") != "100" {
				t.Errorf("榜单查询未取满一批页面：%s", r.URL)
			}
			io.WriteString(w, `{"data":[
				{"site_name":"Team Notes","key":"/doc/9","vote_up":0},
				{"site_name":"Team Notes","key":"/doc/1","vote_up":0},
				{"site_name":"Team Notes","key":"/doc/4","vote_up":5},
				{"site_name":"Team Notes","key":"/doc/3","vote_up":2},
				{"site_name":"Team Notes","key":"/doc/2","vote_up":2},
				{"site_name":"Team Notes","key":"/doc/8","vote_up":2}
			]}`)
		case "/api/v2/stats/page_comment":
			comments := map[string]int{"/doc/9": 3, "/doc/1": 1}
			counts := map[string]int{}
			for _, key := range strings.Split(q.Get("page_keys"), ",") {
				counts[key] = comments[key]
			}
			json.NewEncoder(w).Encode(map[string]any{"data": counts})
		default:
			t.Errorf("意外的评论服务请求：%s", r.URL)
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func checkRankings(t *testing.T, tx *gorm.DB, owner *http.Cookie, request wikiRequest) {
	t.Helper()
	if err := tx.SavePoint("rankings").Error; err != nil {
		t.Fatal(err)
	}
	type entry struct{ ID, Comments, Likes int64 }
	check := func(viewer *http.Cookie, docs, books []entry) {
		t.Helper()
		var ranks struct{ Documents, Books []entry }
		res := request("GET", "rankings", "", viewer, 200)
		if err := json.Unmarshal(res.Body.Bytes(), &ranks); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(ranks.Documents, docs) || !slices.Equal(ranks.Books, books) {
			t.Fatalf("文档榜期望 %v，手册榜期望 %v，实际 %s", docs, books, res.Body)
		}
	}
	// 两位作者手册同路径。文档 8 排在榜外，仍应计入手册的总赞数。
	if err := tx.Exec(`INSERT INTO users (id, email, username) VALUES (9, 'writer@example.com', 'writer');
		INSERT INTO categories (id, user_id, name) VALUES (9, 9, '分类');
		INSERT INTO books (id, user_id, category_id, path, title) VALUES (9, 9, 9, 'public', '另一手册');
		INSERT INTO documents (id, user_id, book_id, title) VALUES (9, 9, 9, '另一篇');
		INSERT INTO documents (id, user_id, book_id, parent_id, title, created_at)
			VALUES (8, 1, 1, 2, '旧文档', now() - interval '2 days')`).Error; err != nil {
		t.Fatal(err)
	}
	docs := []entry{{9, 3, 0}, {4, 0, 5}, {1, 1, 0}, {3, 0, 2}, {2, 0, 2}}
	books := []entry{{1, 1, 11}, {9, 3, 0}}
	check(nil, docs, books)

	request("PUT", "documents/2/permission", `{"permission":"password","password":"secret"}`, owner, 200)
	if err := tx.Exec("UPDATE books SET visible = false WHERE id = 9").Error; err != nil {
		t.Fatal(err)
	}
	check(owner, []entry{{1, 1, 0}}, []entry{{1, 1, 0}})
	request("PUT", "documents/2/permission", `{"permission":"public"}`, owner, 200)
	if err := tx.Exec("UPDATE books SET visible = true WHERE id = 9").Error; err != nil {
		t.Fatal(err)
	}
	check(nil, docs, books)
	if err := tx.RollbackTo("rankings").Error; err != nil {
		t.Fatal(err)
	}
}
