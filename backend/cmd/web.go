//go:build production

package main

import (
	"embed"
	"html/template"
	"io/fs"
	"net/http"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"gorm.io/gorm"
)

//go:embed all:dist
var assets embed.FS

func registerWeb(mux *http.ServeMux, db *gorm.DB, guestbookEnabled bool) {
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
	static := http.FileServerFS(files)
	registerReaderRoutes(mux, page.documentHandler(db, guestbookEnabled), static)
	mux.Handle("GET /", static)
}

func (p pageTemplate) registerIndex(mux *http.ServeMux, load func(*http.Request) *library.SiteSettings) {
	landing, err := assets.ReadFile("dist/landing.html")
	if err != nil {
		panic(err)
	}
	for path, title := range map[string]string{
		"/{$}": "首页", "/recent": "最近", "/books": "知识库", "/category/{id}": "知识库",
		"/review": "注册审核", "/admin/setup": "初始化站长", "/admin/users": "用户管理", "/admin/documents": "文档设置",
		"/account/profile": "基本资料", "/account/security": "账户安全", "/account/storage": "存储空间",
		"/guestbook": "留言板", "/admin/cleanup": "资源清理", "/admin/settings": "站点设置",
	} {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
			data := pageData{Title: title, Site: load(r)}
			if path == "/{$}" {
				data.Landing = template.HTML(landing)
			}
			p.render(w, http.StatusOK, data)
		})
	}
}
