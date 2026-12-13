//go:build production

package main

import (
	"embed"
	"io/fs"
	"net/http"
)

//go:embed all:dist
var assets embed.FS

func registerWeb(mux *http.ServeMux) {
	files, err := fs.Sub(assets, "dist")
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
	mux.HandleFunc("GET /book/{path}/{id}", index)
	mux.HandleFunc("GET /guestbook", index)
	mux.Handle("GET /", http.FileServerFS(files))
}
