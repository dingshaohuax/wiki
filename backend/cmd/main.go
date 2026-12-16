package main

import (
	"cmp"
	"context"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"github.com/dingshaohuax/wiki/backend/internal/library"
	"github.com/dingshaohuax/wiki/backend/internal/platform/database"
	"gorm.io/gorm"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	db, closeDB, err := database.OpenPostgres()
	if err != nil {
		return err
	}
	defer closeDB()
	admin, err := auth.New(db)
	if err != nil {
		return err
	}
	defer admin.Close()
	// 线上用单独账号迁移表，Web 进程只需读写业务数据。
	if os.Getenv("WIKI_AUTO_MIGRATE") != "false" {
		if err := library.Init(db, database.Schema); err != nil {
			return err
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	handler, cleanup := newHandler(db, admin)
	go cleanup.Schedule(ctx)
	server := &http.Server{
		Addr:              cmp.Or(os.Getenv("HTTP_HOST"), "localhost") + ":" + cmp.Or(os.Getenv("HTTP_PORT"), "18081"),
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("知屿 Wiki  http://%s", server.Addr)
	return server.ListenAndServe()
}

func newHandler(db *gorm.DB, admin *auth.Auth) (http.Handler, *library.AssetCleanup) {
	mux := http.NewServeMux()
	config := huma.DefaultConfig("知屿 Wiki", "1.0.0")
	config.DocsPath = "/api/docs"
	config.OpenAPIPath = "/api/openapi"
	config.CreateHooks = nil
	api := humago.New(mux, config)
	admin.Register(api)
	cleanup := library.Register(api, db, admin.Comments)
	registerWeb(mux, db)
	return http.NewCrossOriginProtection().Handler(admin.Middleware(mux)), cleanup
}
