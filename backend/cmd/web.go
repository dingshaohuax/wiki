//go:build production

package main

import (
	"embed"
	"io/fs"
	"net/http"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"gorm.io/gorm"
)

//go:embed all:dist
var assets embed.FS

func registerWeb(mux *http.ServeMux, db *gorm.DB) {
	files, err := fs.Sub(assets, "dist")
	if err != nil {
		panic(err)
	}
	shell, err := fs.ReadFile(files, "index.html")
	if err != nil {
		panic(err)
	}
	page := parsePage(shell)
	page.registerIndex(mux, func(r *http.Request) *library.SiteSettings {
		return siteSettings(db.WithContext(r.Context()))
	})
	document := page.documentHandler(db)
	mux.HandleFunc("GET /book/{path}/{id}", document)
	mux.HandleFunc("GET /article/{id}", document)
	mux.Handle("GET /", http.FileServerFS(files))
}

func (p pageTemplate) registerIndex(mux *http.ServeMux, load func(*http.Request) *library.SiteSettings) {
	for path, title := range map[string]string{
		"/{$}": "最近发布", "/recent": "最近发布", "/books": "全部手册", "/category/{id}": "全部手册",
		"/book/{path}": "手册", "/guestbook": "留言板", "/admin/cleanup": "资源清理", "/admin/settings": "站点设置",
	} {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
			p.render(w, http.StatusOK, pageData{Title: title, Site: load(r)})
		})
	}
}
