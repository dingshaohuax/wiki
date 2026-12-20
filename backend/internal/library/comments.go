package library

import (
	"context"
	"strconv"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/artalk"
	"gorm.io/gorm"
)

func registerComments(admin huma.API, db *gorm.DB, client *artalk.Client) {
	type CommentTarget struct {
		ID      int64  `path:"id" minimum:"1"`
		PageKey string `query:"pageKey" required:"true" pattern:"^/(guestbook(/([a-z][a-z0-9-]{0,30}[a-z0-9]|[1-9][0-9]*))?|doc/[1-9][0-9]*)$"`
	}
	get := func(ctx context.Context, in CommentTarget) (artalk.Comment, error) {
		if key, ok := strings.CutPrefix(in.PageKey, "/guestbook/"); ok {
			if _, err := loadProfile(db.WithContext(ctx).Where(guestbookKeySQL+" = ?", key)); err != nil {
				return artalk.Comment{}, httpError(err)
			}
		} else if key, ok := strings.CutPrefix(in.PageKey, "/doc/"); ok {
			id, err := strconv.ParseInt(key, 10, 64)
			if err != nil {
				return artalk.Comment{}, huma.Error422UnprocessableEntity("文档编号无效")
			}
			var doc Document
			if err := PublicDocuments(db.WithContext(ctx)).Select("documents.id").
				Where("documents.id = ?", id).Take(&doc).Error; err != nil {
				return artalk.Comment{}, httpError(err)
			}
		}
		comment, err := client.Get(ctx, in.ID)
		if err == nil && (comment.ID != in.ID || comment.Site != client.Site || comment.Page != in.PageKey) {
			return artalk.Comment{}, huma.Error404NotFound("未找到此页评论")
		}
		return comment, err
	}

	type editComment struct {
		CommentTarget
		Body struct {
			Content  string `json:"content"`
			Original string `json:"original"`
		}
	}
	huma.Put(admin, "/api/comments/{id}", func(ctx context.Context, in *editComment) (*struct{}, error) {
		if strings.TrimSpace(in.Body.Content) == "" {
			return nil, huma.Error422UnprocessableEntity("评论内容不能为空")
		}
		comment, err := get(ctx, in.CommentTarget)
		if err != nil {
			return nil, err
		}
		if comment.Content != in.Body.Original {
			return nil, huma.Error409Conflict("评论已被修改，请复制当前内容后刷新页面")
		}
		comment.Content = in.Body.Content
		return nil, client.Update(ctx, comment)
	})
	huma.Delete(admin, "/api/comments/{id}", func(ctx context.Context, in *CommentTarget) (*struct{}, error) {
		comment, err := get(ctx, *in)
		if err != nil {
			return nil, err
		}
		return nil, client.Delete(ctx, comment.ID)
	})
}
