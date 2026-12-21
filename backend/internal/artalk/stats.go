package artalk

import (
	"context"
	"errors"
	"log"
	"net/url"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"
)

type Counts struct {
	Comments int64
	Likes    int64
}

type page struct {
	Key   string `json:"key"`
	Site  string `json:"site_name"`
	Likes int64  `json:"vote_up"`
}

// 只缓存互动数字。标题、路径和可见范围每次从 Wiki 读取。
func (c *Client) Stats(ctx context.Context, keys []string) map[string]Counts {
	if c == nil || len(keys) == 0 {
		return nil
	}
	c.statsMu.Lock()
	defer c.statsMu.Unlock()
	if time.Now().Before(c.expires) {
		return c.stats
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	stats, err := c.fetchStats(ctx, keys)
	if err != nil {
		if ctx.Err() == context.Canceled {
			return nil
		}
		log.Printf("读取 Artalk 互动统计失败，按文档创建时间倒序排列：%v", err)
		stats = nil
	}
	c.stats = stats
	c.expires = time.Now().Add(time.Minute)
	return stats
}

func (c *Client) fetchStats(ctx context.Context, keys []string) (map[string]Counts, error) {
	site := "?site_name=" + url.QueryEscape(c.Site)
	var latest struct{ Data []page }
	if err := c.request(ctx, "GET", "/stats/latest_pages"+site+"&limit=100", "", nil, &latest); err != nil {
		return nil, err
	}
	likes := make(map[string]int64)
	for _, p := range latest.Data {
		if p.Site == c.Site {
			likes[p.Key] = p.Likes
		}
	}

	// Artalk 2.10.1 的公开页面列表最多 100 条，不支持分页。仅在截断时补查其余公开文档。
	var batch, older []string
	for _, key := range keys {
		if _, found := likes[key]; found {
			batch = append(batch, key)
		} else if len(latest.Data) == 100 {
			older = append(older, key)
		}
	}
	out := make(map[string]Counts)
	if len(batch) != 0 {
		var result struct{ Data map[string]int64 }
		path := "/stats/page_comment" + site + "&page_keys=" + url.QueryEscape(strings.Join(batch, ","))
		if err := c.request(ctx, "GET", path, "", nil, &result); err != nil {
			return nil, err
		}
		for _, key := range batch {
			comments, ok := result.Data[key]
			if !ok {
				return nil, errors.New("Artalk 缺少页面评论数")
			}
			out[key] = Counts{Comments: comments, Likes: likes[key]}
		}
	}
	if len(older) == 0 {
		return out, nil
	}

	// 匿名查询不包含待审评论，limit=0 只取总数和页面赞数。
	group, work := errgroup.WithContext(ctx)
	group.SetLimit(4)
	counts := make([]Counts, len(older))
	for i, key := range older {
		if work.Err() != nil {
			break
		}
		group.Go(func() error {
			var result struct {
				Count int64
				Page  page
			}
			path := "/comments" + site + "&limit=0&flat_mode=true&page_key=" + url.QueryEscape(key)
			if err := c.request(work, "GET", path, "", nil, &result); err != nil {
				return err
			}
			if result.Page.Key != key || result.Page.Site != c.Site {
				return errors.New("Artalk 页面与请求不符")
			}
			counts[i] = Counts{Comments: result.Count, Likes: result.Page.Likes}
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for i, key := range older {
		out[key] = counts[i]
	}
	return out, nil
}
