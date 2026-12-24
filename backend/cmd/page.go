package main

import (
	"html/template"
	"log"
	"net/http"
	"strings"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"gorm.io/gorm"
)

const pageHead = `<link rel="icon" href="{{if and .Site .Site.Icon}}{{.Site.Icon}}{{else}}/logo.svg{{end}}">
    <title>{{.Title}}{{if .Site}} · {{.Site.Name}}{{end}}</title>
    {{with .Site}}<script id="site-settings" type="application/json">{{.}}</script>{{end}}
    {{with .Profile}}<script id="profile-data" type="application/json" data-guestbook="{{$.Guestbook}}">{{.}}</script>{{end}}
    {{with .Description}}<meta name="description" content="{{.}}">{{end}}
    {{with .Canonical}}<link rel="canonical" href="{{.}}">{{end}}`

type pageTemplate struct {
	tmpl        *template.Template
	interactive bool
}

type pageData struct {
	Title       string
	Description string
	Canonical   string
	Site        *library.SiteSettings
	Profile     *library.Profile
	Guestbook   bool
	Article     *articleData
	Landing     template.HTML
}

func parsePage(index []byte) pageTemplate {
	// 保留 Vite 生成的资源地址和开发环境的热更新脚本，替换入口中的默认图标和标题。
	before, rest, _ := strings.Cut(string(index), "<title>")
	_, after, ok := strings.Cut(rest, "</title>")
	interactive := ok && strings.Contains(after, "</body>")
	if interactive {
		before = strings.Replace(before, `<link rel="icon" href="/logo.svg" />`, "", 1)
		after = strings.Replace(after, `<div id="root">`, `<div id="root">{{.Landing}}`, 1)
		// 只有可启动阅读器的公开文档页才在解析正文前暂时隐藏快照。
		before = strings.Replace(before, "<html", `<html{{if .Article}} data-initial-article{{end}}`, 1)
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
	}
	layout := before + pageHead + strings.Replace(after, "</body>", "{{with .Article}}"+documentBody+"{{end}}</body>", 1)
	return pageTemplate{template.Must(template.New("page").Parse(layout)), interactive}
}

func siteSettings(db *gorm.DB) *library.SiteSettings {
	site, err := library.LoadSiteSettings(db)
	if err != nil {
		// 配置查询失败时仍允许阅读正文，前端可通过接口重试。
		log.Printf("查询站点设置失败: %v", err)
		return nil
	}
	return &site
}

func (p pageTemplate) render(w http.ResponseWriter, status int, data pageData) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	if err := p.tmpl.Execute(w, data); err != nil {
		log.Printf("渲染页面失败: %v", err)
	}
}
