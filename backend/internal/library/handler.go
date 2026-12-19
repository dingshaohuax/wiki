package library

import (
	"context"
	"errors"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/artalk"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"gorm.io/gorm"
)

type body[T any] struct{ Body T }

type itemID struct {
	ID int64 `path:"id" minimum:"1"`
}

type update[T any] struct {
	ID   int64 `path:"id" minimum:"1"`
	Body T
}

type bookPath struct {
	Path     string `path:"path"`
	Username string `query:"username" required:"true" minLength:"2" maxLength:"32"`
	ReadOnly bool   `query:"readonly"`
}

type readDocument struct {
	ID       int64 `path:"id" minimum:"1"`
	ReadOnly bool  `query:"readonly"`
}

type CatalogBook struct {
	Book
	DocumentCount int64 `json:"documentCount"`
}

type Catalog struct {
	Profile    *Profile      `json:"profile,omitempty"`
	Categories []Category    `json:"categories"`
	Books      []CatalogBook `json:"books"`
}

type Handbook struct {
	CanEdit      bool   `json:"canEdit"`
	Book         Book   `json:"book"`
	CategoryName string `json:"categoryName"`
	DocumentList
	Locked bool `json:"locked,omitempty"`
}

type ArticleView struct {
	Article *Document         `json:"article,omitempty"`
	Public  bool              `json:"public"`
	Locked  *ReadLock         `json:"locked,omitempty"`
	Menu    []ArticleMenuItem `json:"menu,omitempty"`
}

type ArticleMenuItem struct {
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	ParentID *int64 `json:"parentId"`
}

type RecentDocument struct {
	Username  string     `json:"username"`
	ID        int64      `json:"id"`
	Title     string     `json:"title"`
	Slug      *string    `json:"slug"`
	BookTitle string     `json:"bookTitle"`
	BookPath  string     `json:"bookPath"`
	Excerpt   string     `json:"excerpt"`
	Image     string     `json:"image,omitempty"`
	CreatedAt *time.Time `json:"createdAt"`
	UpdatedAt time.Time  `json:"updatedAt"`
	Version   int64      `json:"version"`
}

type RecentDocuments struct {
	Documents  []RecentDocument `json:"documents"`
	NextCursor string           `json:"nextCursor"`
}

type NewDocument struct {
	BookID    int64  `json:"bookId" minimum:"1"`
	SectionID *int64 `json:"sectionId,omitempty" nullable:"true" minimum:"1"`
	ParentID  *int64 `json:"parentId,omitempty" nullable:"true" minimum:"1"`
	DocumentDraft
}

type EditDocument struct {
	Version int64 `json:"version" minimum:"1"`
	DocumentDraft
}

// PublicDocuments 始终按访客权限查询，管理员打开公开链接也不例外。
func PublicDocuments(db *gorm.DB) *gorm.DB {
	return db.Model(&Document{}).Where(publicDocument).
		Joins("JOIN books b ON b.id = documents.book_id AND b.visible AND b.view_pwd = ''").
		Joins("JOIN users u ON u.id = b.user_id")
}

const bookFields = "id, category_id, title, description, cover, path, position, " +
	"(SELECT username FROM users WHERE id = books.user_id) AS username, " + accessFields

func Register(api huma.API, db *gorm.DB, comments *artalk.Client) *AssetCleanup {
	api.UseMiddleware(withReader)
	type catalogInput struct {
		Username string `query:"username" maxLength:"32"`
	}
	huma.Get(api, "/api/library", func(ctx context.Context, in *catalogInput) (*body[Catalog], error) {
		var out body[Catalog]
		q := db.WithContext(ctx)
		books := q.Model(&Book{})
		categories := q.Model(&Category{})
		count := q.Model(&Document{}).Select("count(*)").Where("book_id = books.id")
		if in.Username != "" {
			profile, err := LoadProfile(q, in.Username)
			if err != nil {
				return nil, httpError(err)
			}
			out.Body.Profile = &profile
			books = books.Where("user_id = ?", profile.ID)
			categories = categories.Where("user_id = ?", profile.ID)
		}
		if out.Body.Profile == nil || out.Body.Profile.ID != auth.UserID(ctx) {
			books = books.Where(listed)
			categories = categories.Where("EXISTS (SELECT FROM books WHERE category_id = categories.id AND " + listed + ")")
			count = count.Where(visibleDocument)
		}
		if err := categories.Order("id").Find(&out.Body.Categories).Error; err != nil {
			return nil, httpError(err)
		}
		err := books.Select(bookFields+", (?) AS document_count", count).
			Order("position, id").Find(&out.Body.Books).Error
		return &out, httpError(err)
	})

	huma.Get(api, "/api/books/{path}", func(ctx context.Context, in *bookPath) (*body[Handbook], error) {
		var out body[Handbook]
		var row struct {
			Book
			ViewPwd      string
			CategoryName string
		}
		const fields = bookFields + ", user_id, view_pwd, (SELECT name FROM categories WHERE id = books.category_id) AS category_name"
		q := db.WithContext(ctx).Model(&Book{}).Select(fields).
			Where("(user_id = ? OR "+listed+")", auth.UserID(ctx)).
			Where("path = ? AND user_id = (SELECT id FROM users WHERE username = ?)", in.Path, in.Username)
		if err := q.Take(&row).Error; err != nil {
			return nil, httpError(err)
		}
		out.Body.Book = row.Book
		out.Body.CategoryName = row.CategoryName
		out.Body.CanEdit = row.UserID == auth.UserID(ctx)
		if !out.Body.CanEdit && !canRead(ctx, "books", row.ID, row.ViewPwd) {
			out.Body.Locked = true
			out.Body.Documents = []DocumentSummary{}
			out.Body.Sections = []Section{}
			return &out, nil
		}
		err := listDirectory(db.WithContext(ctx), row.ID, out.Body.CanEdit, in.ReadOnly || !out.Body.CanEdit, &out.Body.DocumentList)
		return &out, httpError(err)
	})

	type documentLinkInput struct {
		ID        int64  `path:"id" minimum:"1"`
		CommentID int64  `query:"atk_comment" minimum:"1"`
		NotifyKey string `query:"atk_notify_key" maxLength:"255"`
	}
	type documentLink struct {
		Location string `header:"Location"`
		Cache    string `header:"Cache-Control"`
	}
	huma.Get(api, "/doc/{id}", func(ctx context.Context, in *documentLinkInput) (*documentLink, error) {
		var doc struct{ Username, Path, DocKey string }
		err := PublicDocuments(db.WithContext(ctx)).
			Select("u.username, b.path, COALESCE(slug, documents.id::text) AS doc_key").
			Where("documents.id = ?", in.ID).Take(&doc).Error
		if err != nil {
			return nil, huma.ErrorWithHeaders(httpError(err), http.Header{"Cache-Control": {"no-store"}})
		}
		query := url.Values{}
		if in.CommentID > 0 {
			query.Set("atk_comment", strconv.FormatInt(in.CommentID, 10))
		}
		if in.NotifyKey != "" {
			query.Set("atk_notify_key", in.NotifyKey)
		}
		location := url.URL{Path: "/" + doc.Username + "/" + doc.Path + "/" + doc.DocKey, RawQuery: query.Encode()}
		return &documentLink{location.String(), "no-store"}, nil
	}, func(op *huma.Operation) { op.DefaultStatus = http.StatusFound })

	type recentInput struct {
		Username string `query:"username" maxLength:"32"`
		Edited   bool   `query:"edited"`
		Query    string `query:"q"`
		Cursor   string `query:"cursor"`
	}
	huma.Get(api, "/api/documents/recent", func(ctx context.Context, in *recentInput) (*body[RecentDocuments], error) {
		const pageSize = 10
		// 旧文档没有创建时间，统一排在末尾，仍可按 ID 继续翻页。
		sortTime := "COALESCE(documents.created_at, '-infinity'::timestamptz)"
		var out body[RecentDocuments]
		q := db.WithContext(ctx)
		if in.Edited {
			if auth.UserID(ctx) == 0 || in.Username != auth.Username(ctx) {
				return nil, huma.Error403Forbidden("只能查看自己的最近编辑")
			}
			sortTime = "documents.updated_at"
			q = q.Model(&Document{}).Joins("JOIN books b ON b.id = documents.book_id AND b.user_id = ?", auth.UserID(ctx)).
				Joins("JOIN users u ON u.id = b.user_id")
		} else {
			q = PublicDocuments(q)
		}
		q = q.Select(`documents.id, documents.title, slug, documents.created_at, updated_at, version, u.username,
			left(content, 16384) AS excerpt, b.title AS book_title, b.path AS book_path`)
		if in.Username != "" {
			q = q.Where("u.username = ?", in.Username)
		}
		if term := strings.TrimSpace(in.Query); term != "" {
			if in.Username == "" {
				q = q.Where("strpos(lower(concat_ws(chr(10), documents.title, b.title, '@' || u.username, u.nickname)), lower(?)) > 0", term)
			} else {
				q = q.Where("strpos(lower(documents.title), lower(?)) > 0", term)
			}
		}
		if in.Cursor != "" {
			date, rawID, _ := strings.Cut(in.Cursor, ",")
			id, err := strconv.ParseInt(rawID, 10, 64)
			if err != nil || id < 1 {
				return nil, huma.Error422UnprocessableEntity("无效的分页游标")
			}
			var before *time.Time
			if date != "" {
				t, err := time.Parse(time.RFC3339Nano, date)
				if err != nil {
					return nil, huma.Error422UnprocessableEntity("无效的分页游标")
				}
				before = &t
			}
			q = q.Where("("+sortTime+", documents.id) < (COALESCE(?::timestamptz, '-infinity'), ?)", before, id)
		}
		err := q.Order(sortTime + " DESC, documents.id DESC").Limit(pageSize + 1).Find(&out.Body.Documents).Error
		if err != nil {
			return nil, httpError(err)
		}
		if len(out.Body.Documents) > pageSize {
			out.Body.Documents = out.Body.Documents[:pageSize]
			last := out.Body.Documents[pageSize-1]
			date := ""
			if in.Edited {
				date = last.UpdatedAt.UTC().Format(time.RFC3339Nano)
			} else if last.CreatedAt != nil {
				date = last.CreatedAt.UTC().Format(time.RFC3339Nano)
			}
			out.Body.NextCursor = date + "," + strconv.FormatInt(last.ID, 10)
		}
		for i := range out.Body.Documents {
			doc := &out.Body.Documents[i]
			doc.Excerpt, doc.Image = documentPreview(doc.Excerpt)
		}
		return &out, nil
	})

	// 独立阅读始终排除隐藏内容，解锁前只返回下一步所需的目标。
	type articleInput struct {
		ID   int64 `path:"id" minimum:"1"`
		Root int64 `query:"root" minimum:"1"`
	}
	huma.Get(api, "/api/articles/{id}", func(ctx context.Context, in *articleInput) (*body[ArticleView], error) {
		view, err := loadArticle(db.WithContext(ctx), in.ID, in.Root)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, huma.Error404NotFound("这篇文档暂不可见")
		}
		return &body[ArticleView]{view}, httpError(err)
	})

	huma.Get(api, "/api/documents/{id}", func(ctx context.Context, in *readDocument) (*body[Document], error) {
		var out body[Document]
		q := db.WithContext(ctx)
		if userID := auth.UserID(ctx); userID != 0 {
			own := q.Where(ownedBook, userID)
			if in.ReadOnly {
				own = own.Where(visibleDocument)
			}
			err := own.Select(summaryFields+", content").First(&out.Body, in.ID).Error
			if err == nil {
				return &out, nil
			}
			if !errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, httpError(err)
			}
		}
		doc, err := loadGuardedDocument(q, in.ID, true)
		if err == nil && !doc.canRead(ctx, false) {
			return nil, huma.Error403Forbidden("请输入访问密码")
		}
		out.Body = doc.Document
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, huma.Error404NotFound("这篇文档暂不可见")
		}
		return &out, httpError(err)
	})

	member := auth.Protected(api, false)
	admin := auth.Protected(api, true)
	if comments.CanManage() {
		registerComments(admin, db, comments)
	}
	storage := dogecloud.FromEnv()
	registerAssets(api, member, db, storage)
	registerProfile(member, db)
	registerRankings(api, db, comments)
	registerSiteSettings(api, member, admin, db)
	registerPermissions(api, member, db)
	registerSections(member, db)

	huma.Post(member, "/api/categories", func(ctx context.Context, in *body[CategoryDraft]) (*body[Category], error) {
		return saveCategory(db.WithContext(ctx), 0, in.Body)
	}, created)
	huma.Put(member, "/api/categories/{id}", func(ctx context.Context, in *update[CategoryDraft]) (*body[Category], error) {
		return saveCategory(db.WithContext(ctx), in.ID, in.Body)
	})
	huma.Delete(member, "/api/categories/{id}", func(ctx context.Context, in *itemID) (*struct{}, error) {
		result := db.WithContext(ctx).Where("user_id = ?", auth.UserID(ctx)).Delete(&Category{}, in.ID)
		// PostgreSQL 18 单独用 restrict_violation 表示 ON DELETE RESTRICT。
		var pgErr interface{ SQLState() string }
		if errors.Is(result.Error, gorm.ErrForeignKeyViolated) || (errors.As(result.Error, &pgErr) && pgErr.SQLState() == "23001") {
			return nil, huma.Error409Conflict("请先移走或删除分类下的手册")
		}
		return nil, affected(result)
	})

	huma.Post(member, "/api/books", func(ctx context.Context, in *body[BookInput]) (*body[Book], error) {
		return saveBook(db.WithContext(ctx), 0, in.Body)
	}, created)
	huma.Put(member, "/api/books/{id}", func(ctx context.Context, in *update[BookInput]) (*body[Book], error) {
		return saveBook(db.WithContext(ctx), in.ID, in.Body)
	})
	huma.Delete(member, "/api/books/{id}", func(ctx context.Context, in *itemID) (*struct{}, error) {
		return nil, affected(db.WithContext(ctx).Where("user_id = ?", auth.UserID(ctx)).Delete(&Book{}, in.ID))
	})

	allowDocument := func(op *huma.Operation) { op.MaxBodyBytes = 8 << 20 }
	huma.Post(member, "/api/documents", func(ctx context.Context, in *body[NewDocument]) (*body[Document], error) {
		d := in.Body
		docs, err := appendDocuments(db.WithContext(ctx), ImportDocuments{
			BookID: d.BookID, ParentID: d.ParentID, SectionID: d.SectionID,
			Documents: []ImportEntry{{Title: d.Title, Content: d.Content}},
		})
		if err != nil {
			return nil, httpError(err)
		}
		return &body[Document]{Document{docs[0], d.Content}}, nil
	}, created, allowDocument)

	huma.Post(member, "/api/documents/{id}/duplicate", func(ctx context.Context, in *update[DuplicateDocument]) (*body[DuplicateResult], error) {
		result, err := duplicateDocument(db.WithContext(ctx), in.ID, in.Body)
		return &body[DuplicateResult]{result}, httpError(err)
	}, created, allowDocument)

	huma.Put(member, "/api/documents/{id}", func(ctx context.Context, in *update[EditDocument]) (*body[Document], error) {
		d := in.Body
		title := strings.TrimSpace(d.Title)
		if err := validateDocument(title, d.Content); err != nil {
			return nil, err
		}
		doc := Document{Content: d.Content}
		// 手动保存可单独刷新 HTML，只有标题或 Markdown 变化才算修订。
		result := db.WithContext(ctx).Raw(`UPDATE documents
			SET title = new_title, content = new_content, html = ?,
				version = CASE WHEN (title, content) = (new_title, new_content) THEN version ELSE version + 1 END,
				updated_at = CASE WHEN (title, content) = (new_title, new_content) THEN updated_at ELSE ? END
			FROM (VALUES (?, ?)) AS draft(new_title, new_content)
			WHERE id = ? AND version = ? AND `+ownedBook+returningSummary,
			documentHTML(d.Content), time.Now(), title, d.Content, in.ID, d.Version, auth.UserID(ctx)).Scan(&doc.DocumentSummary)
		if result.Error == nil && result.RowsAffected == 0 {
			return nil, huma.Error409Conflict("文档已在别处修改或删除，请保留当前内容并刷新")
		}
		return &body[Document]{doc}, httpError(result.Error)
	}, allowDocument)
	type importResult struct {
		Documents    []DocumentSummary `json:"documents"`
		FirstContent string            `json:"firstContent,omitempty"`
	}
	huma.Post(member, "/api/documents/import", func(ctx context.Context, in *body[ImportDocuments]) (*body[importResult], error) {
		d := in.Body
		first := d.Documents[0].Content
		docs, err := appendDocuments(db.WithContext(ctx), d)
		out := importResult{Documents: docs}
		if first != d.Documents[0].Content {
			out.FirstContent = d.Documents[0].Content
		}
		return &body[importResult]{out}, httpError(err)
	}, created, func(op *huma.Operation) { op.MaxBodyBytes = 32 << 20 })
	huma.Put(member, "/api/documents/{id}/slug", func(ctx context.Context, in *update[DocumentSlug]) (*body[DocumentSummary], error) {
		doc, err := setSlug(db.WithContext(ctx), in.ID, in.Body.Slug)
		return &body[DocumentSummary]{doc}, httpError(err)
	})
	huma.Put(member, "/api/documents/{id}/visibility", func(ctx context.Context, in *update[DocumentVisibility]) (*body[DocumentSummary], error) {
		var out body[DocumentSummary]
		result := db.WithContext(ctx).Raw(`UPDATE documents SET visible = ? AND view_pwd = '',
			view_pwd = CASE WHEN ? THEN view_pwd ELSE '' END WHERE id = ? AND `+ownedBook+returningSummary,
			in.Body.Visible, in.Body.Visible, in.ID, auth.UserID(ctx)).Scan(&out.Body)
		return &out, affected(result)
	})
	type deleteDocumentInput struct {
		ID      int64 `path:"id" minimum:"1"`
		Cascade bool  `query:"cascade"`
	}
	huma.Delete(member, "/api/documents/{id}", func(ctx context.Context, in *deleteDocumentInput) (*struct{}, error) {
		return nil, httpError(deleteDocument(db.WithContext(ctx), in.ID, in.Cascade))
	})
	return registerCleanup(admin, db, storage)
}

func created(op *huma.Operation) { op.DefaultStatus = http.StatusCreated }

func saveCategory(db *gorm.DB, id int64, d CategoryDraft) (*body[Category], error) {
	d.Name = strings.TrimSpace(d.Name)
	if d.Name == "" {
		return nil, huma.Error422UnprocessableEntity("请输入分类名称")
	}
	userID := auth.UserID(db.Statement.Context)
	if !validCover(d.Cover, categoryCover, userID) {
		return nil, huma.Error422UnprocessableEntity("封面地址无效")
	}
	item := Category{UserID: userID, ID: id, CategoryDraft: d}
	var result *gorm.DB
	if id == 0 {
		result = db.Create(&item)
	} else {
		result = db.Where("user_id = ?", userID).Select("*").Omit("ID", "UserID").Updates(&item)
	}
	return &body[Category]{item}, affected(result)
}

func saveBook(db *gorm.DB, id int64, d BookInput) (*body[Book], error) {
	d.Title = strings.TrimSpace(d.Title)
	if d.Title == "" {
		return nil, huma.Error422UnprocessableEntity("请输入手册标题")
	}
	userID := auth.UserID(db.Statement.Context)
	if !validCover(d.Cover, bookCover, userID) {
		return nil, huma.Error422UnprocessableEntity("封面地址无效")
	}
	item := Book{UserID: userID, Username: auth.Username(db.Statement.Context), ID: id, BookDraft: d.BookDraft}
	if id == 0 {
		item.Visible = d.Visible == nil || *d.Visible
		result := db.Create(&item)
		return &body[Book]{item}, affected(result)
	}
	// 单独编辑手册信息时保留访问权限。
	result := db.Raw(`UPDATE books SET category_id = ?, title = ?, description = ?, cover = ?,
		path = ?, position = ?, visible = coalesce(?, visible) AND view_pwd = '',
		view_pwd = CASE WHEN ? IS FALSE THEN '' ELSE view_pwd END WHERE id = ? AND user_id = ? RETURNING `+bookFields,
		d.CategoryID, d.Title, d.Description, d.Cover, d.Path, d.Position, d.Visible, d.Visible, id, userID).Scan(&item)
	return &body[Book]{item}, affected(result)
}

func affected(result *gorm.DB) error {
	if result.Error == nil && result.RowsAffected == 0 {
		return huma.Error404NotFound("记录不存在")
	}
	return httpError(result.Error)
}

func httpError(err error) error {
	if _, ok := err.(huma.StatusError); ok {
		return err
	}
	// Raw(...).Scan 可能直接返回驱动的错误。
	var pgErr interface{ SQLState() string }
	var state string
	if errors.As(err, &pgErr) {
		state = pgErr.SQLState()
	}
	switch {
	case err == nil:
		return nil
	case errors.Is(err, gorm.ErrRecordNotFound):
		return huma.Error404NotFound("记录不存在")
	case state == "23505", errors.Is(err, gorm.ErrDuplicatedKey):
		return huma.Error409Conflict("手册路径已被使用")
	case state == "23503", errors.Is(err, gorm.ErrForeignKeyViolated):
		return huma.Error409Conflict("所属分类或手册不存在")
	default:
		log.Printf("知识库操作失败: %v", err)
		return huma.Error500InternalServerError("知识库操作失败")
	}
}
