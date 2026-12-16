//go:build production

package main

import (
	"embed"
	"io/fs"
	"net/http"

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
	index := func(w http.ResponseWriter, r *http.Request) {
		http.ServeFileFS(w, r, files, "index.html")
	}
	mux.HandleFunc("GET /recent", index)
	mux.HandleFunc("GET /books", index)
	mux.HandleFunc("GET /category/{id}", index)
	mux.HandleFunc("GET /book/{path}", index)
	document := documentHandler(db, shell)
	mux.HandleFunc("GET /book/{path}/{id}", document)
	mux.HandleFunc("GET /article/{id}", document)
	mux.HandleFunc("GET /guestbook", index)
	mux.HandleFunc("GET /admin/cleanup", index)
	mux.Handle("GET /", http.FileServerFS(files))
}
