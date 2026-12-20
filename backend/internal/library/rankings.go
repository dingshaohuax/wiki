package library

import (
	"cmp"
	"context"
	"slices"
	"strconv"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/artalk"
	"gorm.io/gorm"
)

type rankedItem struct {
	ID       int64   `json:"id"`
	Title    string  `json:"title"`
	Username string  `json:"username"`
	BookPath string  `json:"bookPath"`
	Slug     *string `json:"slug,omitempty"`
	Comments int64   `json:"comments"`
	Likes    int64   `json:"likes"`
}

type rankings struct {
	Documents []rankedItem `json:"documents"`
	Books     []rankedItem `json:"books"`
}

// 同分时保留最近发布顺序。没有互动或未配置 Artalk 时也能展示新内容。
func topFive(items []rankedItem) []rankedItem {
	slices.SortStableFunc(items, func(a, b rankedItem) int {
		return cmp.Compare(2*b.Comments+b.Likes, 2*a.Comments+a.Likes)
	})
	return items[:min(len(items), 5)]
}

func registerRankings(api huma.API, db *gorm.DB, client *artalk.Client) {
	huma.Get(api, "/api/rankings", func(ctx context.Context, _ *struct{}) (*body[rankings], error) {
		var rows []struct {
			ID, BookID                           int64
			Username, Title, BookTitle, BookPath string
			Slug                                 *string
		}
		err := PublicDocuments(db.WithContext(ctx)).
			Select("documents.id, documents.title, documents.slug, documents.book_id, u.username, b.title AS book_title, b.path AS book_path").
			Order("documents.created_at DESC NULLS LAST, documents.id DESC").Find(&rows).Error
		if err != nil {
			return nil, httpError(err)
		}
		keys := make([]string, len(rows))
		for i, row := range rows {
			keys[i] = "/doc/" + strconv.FormatInt(row.ID, 10)
		}
		stats := client.Stats(ctx, keys)
		docs := make([]rankedItem, len(rows))
		books := make([]rankedItem, 0)
		index := make(map[int64]int)
		for i, row := range rows {
			count := stats[keys[i]]
			docs[i] = rankedItem{ID: row.ID, Title: row.Title, Username: row.Username, BookPath: row.BookPath,
				Slug: row.Slug, Comments: count.Comments, Likes: count.Likes}
			if row.BookID == 0 {
				continue
			}
			// 先按手册 ID 汇总所有公开文档，再分别截取两榜。
			j, ok := index[row.BookID]
			if !ok {
				j = len(books)
				index[row.BookID] = j
				books = append(books, rankedItem{ID: row.BookID, Title: row.BookTitle, Username: row.Username, BookPath: row.BookPath})
			}
			books[j].Comments += count.Comments
			books[j].Likes += count.Likes
		}
		return &body[rankings]{Body: rankings{Documents: topFive(docs), Books: topFive(books)}}, nil
	})
}
