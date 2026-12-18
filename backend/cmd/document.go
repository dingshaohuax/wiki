package main

import (
	"errors"
	"html/template"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"gorm.io/gorm"
)

const documentBody = `<main id="initial-article" class="reader-shell{{if .Standalone}} reader-standalone{{end}}">
      <article class="reader-paper" data-md-editor-layout="readonly">
        <h1 class="reader-title">{{.Title}}</h1>
        <div class="initial-body">{{if .Body}}{{.Body}}{{else}}<pre>{{.Content}}</pre>{{end}}</div>
      </article>
      {{if .EmbedDocument}}<script id="initial-document" type="application/json">{{.Document}}</script>{{end}}
    </main>`

type articleData struct {
	library.DocumentPage
	Canonical  string
	Body       template.HTML
	Standalone bool
	// 独立页通过单篇接口校验权限并获取正文，无需再内嵌一份 Markdown。
	EmbedDocument bool
}

func documentHandler(db *gorm.DB, index []byte) http.HandlerFunc {
	return parsePage(index).documentHandler(db)
}

func (p pageTemplate) documentHandler(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		path := r.PathValue("path")
		standalone := path == ""
		q := db.WithContext(r.Context())
		data := pageData{Site: siteSettings(q), Title: "手册"}
		var page library.DocumentPage
		var err error
		if standalone {
			data.Title = "独立阅读"
			w.Header().Set("X-Robots-Tag", "noindex")
			page, err = library.PublicArticlePage(q, r.PathValue("id"), r.URL.Query().Get("root"))
		} else {
			page, err = library.PublicDocumentPage(q, path, r.PathValue("id"))
		}
		if err != nil {
			// 管理员仍能通过带会话的 API 打开私密稿件，HTML 始终只含公开数据。
			w.Header().Set("X-Robots-Tag", "noindex")
			status := http.StatusNotFound
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				log.Printf("查询公开文档失败: %v", err)
				status = http.StatusInternalServerError
			}
			p.render(w, status, data)
			return
		}
		key := strconv.FormatInt(page.ID, 10)
		canonical := url.URL{Scheme: "http", Host: r.Host, Path: "/article/" + key}
		if !standalone {
			if page.Slug != nil {
				key = *page.Slug
			}
			canonical.Path = "/book/" + path + "/" + key
		}
		if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
			canonical.Scheme = "https"
		}

		// html 仅在后端保存 Markdown 时生成，空值由模板转义并展示原文。
		var body template.HTML
		if strings.TrimSpace(page.HTML) != "" {
			body = template.HTML(page.HTML)
		}
		data.Title = page.Title
		if page.BookTitle != "" {
			data.Title += " · " + page.BookTitle
		}
		data.Article = &articleData{page, canonical.String(), body, standalone, p.interactive && !standalone}
		p.render(w, http.StatusOK, data)
	}
}
