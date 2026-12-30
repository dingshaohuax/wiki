package library

import (
	"cmp"
	"errors"
	"html"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/extension"
	"golang.org/x/text/cases"
	"golang.org/x/text/language"
	"golang.org/x/text/unicode/norm"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type DocumentList struct {
	Documents []DocumentSummary `json:"documents"`
	Sections  []Section         `json:"sections"`
}

type DuplicateDocument struct {
	Version int64  `json:"version" minimum:"1"`
	Content string `json:"content"`
}

type DuplicateResult struct {
	Document Document `json:"document"`
	DocumentList
}

type ImportDocuments struct {
	ResolveLinks bool          `json:"resolveLinks,omitempty"`
	BookID       int64         `json:"bookId" minimum:"1"`
	SectionID    *int64        `json:"sectionId,omitempty" nullable:"true" minimum:"1"`
	ParentID     *int64        `json:"parentId,omitempty" nullable:"true" minimum:"1"`
	Documents    []ImportEntry `json:"documents" nullable:"false" minItems:"1" maxItems:"1000"`
}

type ImportEntry struct {
	Hidden      bool   `json:"hidden,omitempty"`
	ParentIndex *int   `json:"parentIndex" minimum:"0"`
	Title       string `json:"title" maxLength:"180"`
	Content     string `json:"content" maxLength:"2000000"`
}

type MoveDocument struct {
	TargetID   int64  `json:"targetId" minimum:"1"`
	TargetType string `json:"targetType,omitempty" enum:"document,section"`
	Placement  string `json:"placement" enum:"before,after,inside"`
}

type DocumentSlug struct {
	Slug           string `json:"slug"`
	ExpectedBookID int64  `json:"expectedBookId" minimum:"1"`
}

func listDirectory(db *gorm.DB, bookID int64, owner, readOnly bool, list *DocumentList) error {
	var rows []struct {
		DocumentSummary
		ViewPwd string
	}
	q := db.Model(&Document{}).Select(summaryFields+", view_pwd").Where("book_id = ?", bookID)
	if readOnly {
		q = q.Where(visibleDocument)
	}
	if err := q.Order("parent_id NULLS FIRST, position, id").Find(&rows).Error; err != nil {
		return err
	}
	list.Documents = make([]DocumentSummary, len(rows))
	visibleSections := make(map[int64]bool)
	for i, row := range rows {
		row.Locked = !owner && !canRead(db.Statement.Context, "documents", row.ID, row.ViewPwd)
		list.Documents[i] = row.DocumentSummary
		if readOnly && row.SectionID != nil && row.ParentID == nil {
			visibleSections[*row.SectionID] = true
		}
	}
	if err := db.Where("book_id = ?", bookID).Order("position, id").Find(&list.Sections).Error; err != nil {
		return err
	}
	// 只读目录不暴露空分组或仅含隐藏文档的分组标题。
	if readOnly {
		list.Sections = slices.DeleteFunc(list.Sections, func(s Section) bool { return !visibleSections[s.ID] })
	}
	return nil
}

type DocumentPage struct {
	Document
	HTML      string `json:"-"`
	BookTitle string
}

// 首屏直接使用生成的 HTML，保持 Goldmark 默认的安全模式，禁用原生 HTML 和危险链接。
var documentMarkdown = goldmark.New(goldmark.WithExtensions(extension.GFM))

func documentHTML(content string) string {
	content = stripBlockMarkers(content)
	var out strings.Builder
	if err := documentMarkdown.Convert([]byte(content), &out); err != nil {
		return "<pre>" + html.EscapeString(content) + "</pre>"
	}
	return out.String()
}

// 直达链接与阅读器一样，允许使用当前 Slug 或原始数字 ID。
func PublicDocumentPage(db *gorm.DB, username, path, key string) (DocumentPage, error) {
	var page DocumentPage
	q := PublicDocuments(db).Select("documents.*, b.title AS book_title").
		Where("u.username = ? AND b.path = ?", username, path)
	key = normalizeSlug(key)
	if id, err := strconv.ParseInt(key, 10, 64); err == nil && id > 0 && strconv.FormatInt(id, 10) == key {
		q = q.Where("documents.id = ?", id)
	} else {
		q = q.Where("documents.slug = ?", key)
	}
	err := q.Take(&page).Error
	return page, err
}

// 独立阅读只接受稳定的文档 ID，不返回手册标题或路径。
func PublicArticlePage(db *gorm.DB, key, root string) (DocumentPage, error) {
	var page DocumentPage
	id, err := strconv.ParseInt(key, 10, 64)
	if err != nil || id < 1 || strconv.FormatInt(id, 10) != key {
		return page, gorm.ErrRecordNotFound
	}
	q := PublicDocuments(db).Select("documents.*").Where("documents.id = ?", id)
	// 公开正文已要求整条路径无密码。带分享范围时还需确认文档未被移出该分支。
	if root != "" && root != key {
		q = q.Where("EXISTS ("+ancestors+"SELECT 1 FROM ancestors WHERE id::text = ?)", root)
	}
	err = q.Take(&page).Error
	return page, err
}

func (page DocumentPage) Description() string {
	excerpt, _ := documentPreview(page.Content)
	return cmp.Or(excerpt, page.Title)
}

// 摘要和首图只使用前 16384 字，若需全文首图可在保存时提取并存储。
const markdownImage = `!\[(?:\\.|[^\]\\\n])*\]\([ \t]*(?:<([^>\n]+)>|([^\s)]*))(?:[ \t]+[^\n)]*)?\)`

var (
	excerptBlocks = regexp.MustCompile("(?ms)^ {0,3}```.*?(?:^ {0,3}```|\\z)|^ {0,3}~~~.*?(?:^ {0,3}~~~|\\z)|<!--.*?(?:-->|\\z)")
	previewImages = regexp.MustCompile(`(?i)\x60[^\x60\n]*\x60|` + markdownImage + `|<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>`)
	excerptMarkup = regexp.MustCompile(`(?m)^#{1,6}[ \t]+.*$|^[-+*>] |` + markdownImage + `|</?[a-zA-Z][^>\n]*>|\*\*|~~|\x60`)
	excerptLinks  = regexp.MustCompile(`\[([^\]\n]+)\]\([^\n)]*\)`)
)

func documentPreview(markdown string) (string, string) {
	// 列表多取一个引用的长度，避免截断后单行引用无法匹配、露出部分 ID。
	if len(markdown) > 16384 {
		remaining := 16384
		for i := range markdown {
			if remaining == 0 {
				start := strings.LastIndexByte(markdown[:i], '\n') + 1
				line, _, _ := strings.Cut(markdown[start:min(i+48, len(markdown))], "\n")
				if blockMarker.MatchString(line) {
					i = start
				}
				markdown = markdown[:i]
				break
			}
			remaining--
		}
	}
	text := strings.ReplaceAll(markdown, "\r\n", "\n")
	text = excerptBlocks.ReplaceAllString(text, "")
	text = stripBlockMarkers(text)
	var image string
	for _, match := range previewImages.FindAllStringSubmatch(text, -1) {
		src := cmp.Or(match[1], match[2], html.UnescapeString(cmp.Or(match[3], match[4])))
		if src == "" || len(src) > 2048 {
			continue
		}
		local := strings.HasPrefix(src, "/") && !strings.HasPrefix(src, "//") && !strings.ContainsAny(src, "\\\r\n\t")
		if local || validExternalURL(src) {
			image = src
			break
		}
	}
	text = excerptMarkup.ReplaceAllString(text, "")
	text = excerptLinks.ReplaceAllString(text, "$1")
	first, _, _ := strings.Cut(strings.TrimSpace(text), "\n\n")
	first = strings.Join(strings.Fields(first), " ")
	if runes := []rune(first); len(runes) > 120 {
		first = string(runes[:120]) + "…"
	}
	return first, image
}

// 修改目录前先锁同一行手册，避免并发修改导致目录成环或误删新子文档。
func lockBook(tx *gorm.DB, kind string, id int64) (int64, error) {
	q := tx.Select("id").Where("user_id = ?", auth.UserID(tx.Statement.Context)).Clauses(clause.Locking{Strength: "UPDATE"})
	switch kind {
	case "document":
		q = q.Where("id = (SELECT book_id FROM documents WHERE id = ?)", id)
	case "section":
		q = q.Where("id = (SELECT book_id FROM book_sections WHERE id = ?)", id)
	default:
		q = q.Where("id = ?", id)
	}
	var book Book
	err := q.Take(&book).Error
	return book.ID, err
}

func validateDocument(title, content string) error {
	if title == "" {
		return huma.Error422UnprocessableEntity("请输入文档标题")
	}
	if containsNUL(title, content) {
		return huma.Error422UnprocessableEntity("文档中含有无效的空字符")
	}
	return nil
}

func saveDocument(db *gorm.DB, id int64, d EditDocument) (Document, error) {
	doc := Document{Content: d.Content}
	userID := auth.UserID(db.Statement.Context)
	title := strings.TrimSpace(d.Title)
	if err := validateDocument(title, d.Content); err != nil {
		return doc, err
	}
	if err := validateBlocks(d); err != nil {
		return doc, err
	}
	html := documentHTML(d.Content)
	changed := huma.Error409Conflict("文档已在别处修改或删除，请保留当前内容并刷新")
	save := func(tx *gorm.DB, blocksChanged bool) error {
		result := tx.Raw(`UPDATE documents
				SET title = new_title, content = new_content,
					html = CASE WHEN content = new_content THEN html ELSE ? END,
					version = CASE WHEN (title, content) = (new_title, new_content) AND NOT blocks_changed THEN version ELSE version + 1 END,
					updated_at = CASE WHEN (title, content) = (new_title, new_content) AND NOT blocks_changed THEN updated_at ELSE ? END
				FROM (VALUES (?, ?, ?::boolean)) AS draft(new_title, new_content, blocks_changed)
				WHERE id = ? AND version = ? AND user_id = ?
					AND (? OR NOT EXISTS (SELECT FROM document_blocks WHERE document_id = documents.id))`+returningSummary,
			html, time.Now(), title, d.Content, blocksChanged, id, d.Version, userID, len(d.Blocks) != 0).
			Scan(&doc.DocumentSummary)
		if result.Error == nil && result.RowsAffected == 0 {
			return changed
		}
		return result.Error
	}
	// 省略 blocks 与空数组等价。普通文档一次更新即可，库里还有块时再锁行清理。
	if len(d.Blocks) == 0 {
		if err := save(db, false); !errors.Is(err, changed) {
			return doc, err
		}
	}
	err := db.Transaction(func(tx *gorm.DB) error {
		lock := tx.Raw("SELECT id FROM documents WHERE id = ? AND version = ? AND user_id = ? FOR UPDATE",
			id, d.Version, userID).Scan(&doc.ID)
		if lock.Error != nil {
			return lock.Error
		}
		if lock.RowsAffected == 0 {
			return changed
		}
		blocksChanged, err := syncBlocks(tx, id, d.Blocks)
		if err != nil {
			return err
		}
		return save(tx, blocksChanged)
	})
	return doc, err
}

// 原文不允许空字符。ZIP 导入用两个空字符包围批内序号，普通文本和代码示例不会被误替换。
var importID = regexp.MustCompile("\x00[0-9]{1,3}\x00")

func appendDocuments(db *gorm.DB, batch ImportDocuments) ([]DocumentSummary, error) {
	bookID, parentID, entries := batch.BookID, batch.ParentID, batch.Documents
	if parentID != nil && batch.SectionID != nil {
		return nil, huma.Error422UnprocessableEntity("子文档跟随父文档，不能单独指定分组")
	}
	// 序列不保证连续。锁手册前预取整批 ID，先解析附件归属和章节互链，再渲染 HTML。
	var ids []int64
	if err := db.Raw("SELECT nextval(pg_get_serial_sequence('documents', 'id')) FROM generate_series(1, ?)", len(entries)).Scan(&ids).Error; err != nil {
		return nil, err
	}
	total := 0
	for i, entry := range entries {
		if entry.ParentIndex != nil && (*entry.ParentIndex < 0 || *entry.ParentIndex >= i) {
			return nil, huma.Error422UnprocessableEntity("父文档必须排在子文档之前")
		}
		entry.Title = strings.TrimSpace(entry.Title)
		entry.Content = stripBlockMarkers(entry.Content)
		if batch.ResolveLinks && strings.ContainsRune(entry.Content, 0) {
			entry.Content = importID.ReplaceAllStringFunc(entry.Content, func(marker string) string {
				idx, _ := strconv.Atoi(marker[1 : len(marker)-1])
				if idx >= len(ids) {
					return marker // 保留无效标记，交给 validateDocument 拒绝整批写入。
				}
				return strconv.FormatInt(ids[idx], 10)
			})
			if utf8.RuneCountInString(entry.Content) > 2_000_000 {
				return nil, huma.Error413RequestEntityTooLarge("文档正文不能超过 200 万字")
			}
		}
		if err := validateDocument(entry.Title, entry.Content); err != nil {
			return nil, err
		}
		entries[i] = entry
		total += len(entry.Title) + len(entry.Content)
	}
	if total > 20<<20 {
		return nil, huma.Error413RequestEntityTooLarge("一次最多导入 20 MiB 文档")
	}

	// 在锁定手册前完成渲染，随后将 Markdown 和 HTML 一起写入。
	type storedDocument struct {
		Document
		UserID int64
		HTML   string
	}
	docs := make([]storedDocument, len(entries))
	for i, entry := range entries {
		docs[i].UserID = auth.UserID(db.Statement.Context)
		docs[i].Content = entry.Content
		docs[i].HTML = documentHTML(entry.Content)
	}
	result := make([]DocumentSummary, len(entries))
	err := db.Transaction(func(tx *gorm.DB) error {
		if _, err := lockBook(tx, "book", bookID); err != nil {
			return err
		}
		if parentID != nil {
			if err := tx.Select("id").Where("book_id = ?", bookID).Take(&Document{}, *parentID).Error; err != nil {
				return err
			}
		}
		next, err := reservePositions(tx, batch, ids)
		if err != nil {
			return err
		}

		positions := make(map[int]int32)
		for i, entry := range entries {
			s := DocumentSummary{ID: ids[i], BookID: bookID, Title: entry.Title, Access: Access{Visible: !entry.Hidden}, Version: 1}
			if p := entry.ParentIndex; p != nil {
				positions[*p]++
				s.ParentID, s.Position = &ids[*p], positions[*p]
			} else {
				s.ParentID, s.SectionID, s.Position = parentID, batch.SectionID, int32(min(next, math.MaxInt32))
				next++
			}
			docs[i].DocumentSummary = s
		}
		if err := tx.Create(&docs).Error; err != nil {
			return err
		}
		for i := range docs {
			result[i] = docs[i].DocumentSummary
		}
		return nil
	})
	return result, err
}

func duplicateDocument(db *gorm.DB, id int64, input DuplicateDocument) (DuplicateResult, error) {
	var result DuplicateResult
	var source Document
	userID := auth.UserID(db.Statement.Context)
	if err := db.Select("title, content, version").Where("user_id = ?", userID).Take(&source, id).Error; err != nil {
		return result, err
	}
	// 副本不包含加密块。去掉客户端的资源换址标记后，应与作者读取再移除容器的正文完全一致。
	const changed = "原文档已修改，请刷新后再创建副本"
	if input.Version != source.Version || strings.ReplaceAll(input.Content, "\x00", "") != duplicateContent(source.Content) {
		return result, huma.Error409Conflict(changed)
	}
	var targetID int64
	if err := db.Raw("SELECT nextval(pg_get_serial_sequence('documents', 'id'))").Scan(&targetID).Error; err != nil {
		return result, err
	}
	content, err := resolveDuplicateAssets(db, id, targetID, input.Content)
	if err != nil {
		return result, err
	}
	content = stripBlockMarkers(content)
	if utf8.RuneCountInString(content) > 2_000_000 {
		return result, huma.Error413RequestEntityTooLarge("文档正文不能超过 200 万字")
	}
	const suffix = "（副本）"
	runes := []rune(source.Title)
	title := string(runes[:min(len(runes), 180-utf8.RuneCountInString(suffix))]) + suffix
	if err := validateDocument(title, content); err != nil {
		return result, err
	}
	html := documentHTML(content)

	// 正文渲染期间不占用写锁。锁定后复核版本，并按原文档的最新位置插入同级副本。
	err = db.Transaction(func(tx *gorm.DB) error {
		current, err := lockDocument(tx, id, 0)
		if err != nil {
			return err
		}
		if current.Version != input.Version {
			return huma.Error409Conflict(changed)
		}
		result.Document.Content = content
		bookID := current.BookID
		if bookID == 0 {
			result.DocumentList = DocumentList{Documents: []DocumentSummary{}, Sections: []Section{}}
			return tx.Raw(`INSERT INTO documents (id, user_id, category_id, title, content, html, visible)
				VALUES (?, ?, nullif(?::bigint, 0), ?, ?, ?, false)`+returningSummary,
				targetID, userID, current.CategoryID, title, content, html).Scan(&result.Document.DocumentSummary).Error
		}
		order, err := loadOrder(tx, bookID)
		if err != nil {
			return err
		}
		parent := order.parent[id]
		at := slices.Index(order.children[parent], id) + 1
		position, err := order.insert(tx, parent, at, []int64{targetID})
		if err != nil {
			return err
		}
		if err := tx.Raw(`INSERT INTO documents (id, user_id, book_id, parent_id, section_id, title, content, html, visible, position)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, false, ?)`+returningSummary,
			targetID, userID, bookID, current.ParentID, current.SectionID, title, content, html, position).Scan(&result.Document.DocumentSummary).Error; err != nil {
			return err
		}
		return listDirectory(tx, bookID, true, false, &result.DocumentList)
	})
	return result, err
}

var slugPattern = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(-[\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*$`)

const summaryFields = `id, book_id, category_id, parent_id, section_id, slug, title, position, version, updated_at, ` + accessFields
const returningSummary = ` RETURNING ` + summaryFields

func normalizeSlug(value string) string {
	clean := norm.NFC.String(strings.TrimSpace(value))
	return norm.NFC.String(cases.Lower(language.Und).String(clean))
}

func setSlug(db *gorm.DB, id int64, input DocumentSlug) (DocumentSummary, error) {
	var doc DocumentSummary
	slug := normalizeSlug(input.Slug)
	if slug != "" && (utf8.RuneCountInString(slug) > 80 || !slugPattern.MatchString(slug) || strings.Trim(slug, "0123456789") == "") {
		return doc, huma.Error422UnprocessableEntity("路径最多 80 字，可用文字、数字和短横线，不能为纯数字")
	}
	userID := auth.UserID(db.Statement.Context)
	result := db.Raw(`UPDATE documents SET slug = nullif(?, '') WHERE id = ? AND user_id = ? AND book_id = ?`+returningSummary,
		slug, id, userID, input.ExpectedBookID).Scan(&doc)
	if result.Error == nil && result.RowsAffected == 0 {
		if err := db.Select("id").Where("user_id = ?", userID).Take(&Document{}, id).Error; err != nil {
			return doc, err
		}
		return doc, huma.Error409Conflict("文档已移到其他位置，请刷新后重新确认")
	}
	var pgErr interface{ SQLState() string }
	if errors.Is(result.Error, gorm.ErrDuplicatedKey) || (errors.As(result.Error, &pgErr) && pgErr.SQLState() == "23505") {
		return doc, huma.Error409Conflict("本手册已使用这个文档路径")
	}
	return doc, result.Error
}

func deleteDocument(db *gorm.DB, id, expectedBookID int64, cascade bool) error {
	return db.Transaction(func(tx *gorm.DB) error {
		doc, err := lockDocument(tx, id, 0)
		if err != nil {
			return err
		}
		if doc.BookID != expectedBookID {
			return huma.Error409Conflict("文档已移到其他位置，请刷新后重新确认")
		}
		if !cascade && doc.BookID != 0 {
			children, err := hasChildren(tx, doc)
			if err != nil {
				return err
			}
			if children {
				return huma.Error409Conflict("文档包含子文档，请刷新目录后确认是否一起删除")
			}
		}
		return affected(tx.Delete(&Document{}, id))
	})
}
