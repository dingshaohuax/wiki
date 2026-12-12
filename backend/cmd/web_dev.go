//go:build !production

package main

import "net/http"

func registerWeb(mux *http.ServeMux) {
	mux.Handle("GET /{$}", http.RedirectHandler("/api/docs", http.StatusFound))
}
