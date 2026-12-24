//go:build !production

package main

import (
	"bytes"
	"cmp"
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"sync"
	"time"

	"gorm.io/gorm"
)

func registerWeb(mux *http.ServeMux, db *gorm.DB, guestbookEnabled bool) {
	mux.Handle("GET /{$}", http.RedirectHandler("/api/docs", http.StatusFound))
	// 仅取本机 Vite 已处理的入口，不转发 Cookie，也不根据请求 Host 访问其他站点。
	indexURL := "http://" + net.JoinHostPort("localhost", cmp.Or(os.Getenv("UI_PORT"), "5174")) + "/index.html"
	vite := &http.Client{
		Timeout:       3 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	loadIndex := func(ctx context.Context) []byte {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, indexURL, nil)
		if err != nil {
			return nil
		}
		res, err := vite.Do(req)
		if err != nil {
			return nil
		}
		defer res.Body.Close()
		index, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		if err != nil || res.StatusCode != http.StatusOK || !bytes.Contains(index, []byte(`id="root"`)) {
			return nil
		}
		return index
	}
	// 模板变更后仍支持热更新，普通请求复用上一次解析结果，不缓存站点配置和正文。
	var mu sync.Mutex
	var previous []byte
	var handler http.HandlerFunc
	handlerFor := func(index []byte) http.HandlerFunc {
		mu.Lock()
		defer mu.Unlock()
		if handler == nil || !bytes.Equal(index, previous) {
			handler = parsePage(index).documentHandler(db, guestbookEnabled)
			previous = index
		}
		return handler
	}
	document := func(w http.ResponseWriter, r *http.Request) {
		handlerFor(loadIndex(r.Context()))(w, r)
	}
	registerReaderRoutes(mux, document, http.NotFoundHandler())
}
