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

const documentHead = `<title>{{.Title}}{{if .BookTitle}} · {{.BookTitle}}{{end}} · 知屿 Wiki</title>
    <meta name="description" content="{{.Description}}">
    <link rel="canonical" href="{{.Canonical}}">`

const documentBody = `<main id="initial-article" class="reader-shell{{if .Standalone}} reader-standalone{{end}}">
      <article class="reader-paper" data-md-editor-layout="readonly">
        <h1 class="reader-title">{{.Title}}</h1>
        <div class="initial-body">{{if .Body}}{{.Body}}{{else}}<pre>{{.Content}}</pre>{{end}}</div>
      </article>
      {{if .EmbedDocument}}<script id="initial-document" type="application/json">{{.Document}}</script>{{end}}
    </main>`

func documentHandler(db *gorm.DB, index []byte) http.HandlerFunc {
	// 保留 Vite 生成的资源地址和开发环境的热更新脚本。
	before, rest, _ := strings.Cut(string(index), "<title>")
	_, after, ok := strings.Cut(rest, "</title>")
	interactive := ok && strings.Contains(after, "</body>")
	if interactive {
		// 只有可启动阅读器的公开文档页才在解析正文前暂时隐藏快照。
		before = strings.Replace(before, "<html", "<html data-initial-article", 1)
	} else {
		// Vite 未启动或模板暂不可用时，直接返回无需脚本的阅读页。
		before = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>
      :root { color-scheme: light dark; font: 1rem/1.65 system-ui, sans-serif }
      body { max-width: 48rem; margin: auto; padding: 1rem; overflow-wrap: anywhere }
      img { max-width: 100%; height: auto }
      pre, table { display: block; overflow: auto }
      pre:not(:has(code)) { white-space: pre-wrap }
      a[title="attachment"] { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
    </style>`
		after = `</head><body></body></html>`
		index = []byte(before + "<title>知屿 Wiki</title>" + after)
	}
	layout := before + documentHead + strings.Replace(after, "</body>", documentBody+"</body>", 1)
	tmpl := template.Must(template.New("document").Parse(layout))

	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		path := r.PathValue("path")
		standalone := path == ""
		q := db.WithContext(r.Context())
		var page library.DocumentPage
		var err error
		if standalone {
			w.Header().Set("X-Robots-Tag", "noindex")
			page, err = library.PublicArticlePage(q, r.PathValue("id"))
		} else {
			page, err = library.PublicDocumentPage(q, path, r.PathValue("id"))
		}
		if err != nil {
			// 管理员仍能通过带会话的 API 打开私密稿件，HTML 始终只含公开数据。
			w.Header().Set("X-Robots-Tag", "noindex")
			if errors.Is(err, gorm.ErrRecordNotFound) {
				w.WriteHeader(http.StatusNotFound)
			} else {
				log.Printf("查询公开文档失败: %v", err)
				w.WriteHeader(http.StatusInternalServerError)
			}
			w.Write(index)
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
		err = tmpl.Execute(w, struct {
			library.DocumentPage
			Canonical  string
			Body       template.HTML
			Standalone bool
			// 独立页通过单篇接口校验权限并获取正文，无需再内嵌一份 Markdown。
			EmbedDocument bool
		}{page, canonical.String(), body, standalone, interactive && !standalone})
		if err != nil {
			log.Printf("渲染文档页失败: %v", err)
		}
	}
}
