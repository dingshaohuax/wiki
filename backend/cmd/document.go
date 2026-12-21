package main

import (
	"errors"
	"html/template"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/dingshaohuax/wiki/backend/internal/auth"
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
	Body       template.HTML
	Standalone bool
	// 独立页通过单篇接口校验权限并获取正文，无需再内嵌一份 Markdown。
	EmbedDocument bool
}

func registerReaderRoutes(mux *http.ServeMux, page http.HandlerFunc, fallback http.Handler) {
	mux.HandleFunc("GET /article/{id}", page)
	mux.HandleFunc("GET /guestbook/{username}", page)
	for _, route := range []string{"GET /{username}", "GET /{username}/{path}", "GET /{username}/{path}/{id}"} {
		mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			if !auth.ValidUsername(r.PathValue("username")) {
				fallback.ServeHTTP(w, r)
				return
			}
			page(w, r)
		})
	}
}

func canonicalURL(r *http.Request, path string) string {
	u := url.URL{Scheme: "http", Host: r.Host, Path: path}
	if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
		u.Scheme = "https"
	}
	return u.String()
}

func documentHandler(db *gorm.DB, index []byte) http.HandlerFunc {
	return parsePage(index).documentHandler(db)
}

func (p pageTemplate) documentHandler(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		username, path, id := r.PathValue("username"), r.PathValue("path"), r.PathValue("id")
		q := db.WithContext(r.Context())
		data := pageData{Site: siteSettings(q), Title: "手册"}
		var page library.DocumentPage
		var err error
		switch {
		case id == "" && path == "":
			data.Title = "个人主页"
			var profile library.Profile
			guestbook := strings.HasPrefix(r.URL.Path, "/guestbook/")
			// Artalk 通知使用数字页面键，浏览器按当前用户名打开个人留言板。
			if guestbook && !auth.ValidUsername(username) {
				profile, err = library.LoadGuestbookByID(q, username)
				if err == nil {
					query := r.URL.Query()
					params := url.Values{"atk_comment": query["atk_comment"], "atk_notify_key": query["atk_notify_key"]}
					dest := url.URL{Path: "/guestbook/" + profile.Username, RawQuery: params.Encode()}
					w.Header().Set("Cache-Control", "no-store")
					http.Redirect(w, r, dest.String(), http.StatusFound)
					return
				}
			} else {
				profile, err = library.LoadProfile(q, username)
			}
			if err == nil {
				data.Title = profile.Nickname
				data.Description = profile.Bio
				data.Canonical = canonicalURL(r, "/"+username)
				if guestbook {
					data.Title += "的留言板"
					data.Canonical = canonicalURL(r, "/guestbook/"+username)
				}
			}
		case id == "":
			// 隐藏和加密手册仍返回前端入口，由 API 校验会话及访问密码。
			var book struct{ Title, Description string }
			err = q.Table("books b").Select("b.title, b.description").
				Joins("JOIN users u ON u.id = b.user_id").Where("b.visible AND b.view_pwd = ''").
				Where("u.username = ? AND b.path = ?", username, path).Take(&book).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				w.Header().Set("X-Robots-Tag", "noindex")
				err = nil
			} else if err == nil {
				data.Title, data.Description = book.Title, book.Description
				data.Canonical = canonicalURL(r, "/"+username+"/"+path)
			}
		case path == "":
			data.Title = "独立阅读"
			page, err = library.PublicArticlePage(q, id, r.URL.Query().Get("root"))
			// 手册章节仍以手册地址为主，独立文档只有这一份公开正文。
			if page.BookID != 0 || r.URL.Query().Has("edit") {
				w.Header().Set("X-Robots-Tag", "noindex")
			}
		default:
			page, err = library.PublicDocumentPage(q, username, path, id)
		}
		if err != nil {
			// 作者仍能通过带会话的 API 打开私密稿件，HTML 始终只含公开数据。
			w.Header().Set("X-Robots-Tag", "noindex")
			status := http.StatusNotFound
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				log.Printf("查询公开页面失败: %v", err)
				status = http.StatusInternalServerError
			}
			p.render(w, status, data)
			return
		}
		if id == "" {
			p.render(w, http.StatusOK, data)
			return
		}
		standalone := path == ""
		key := strconv.FormatInt(page.ID, 10)
		if standalone {
			data.Canonical = canonicalURL(r, "/article/"+key)
		} else {
			if page.Slug != nil {
				key = *page.Slug
			}
			data.Canonical = canonicalURL(r, "/"+username+"/"+path+"/"+key)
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
		data.Description = page.Description()
		data.Article = &articleData{page, body, standalone, p.interactive && !standalone}
		p.render(w, http.StatusOK, data)
	}
}
