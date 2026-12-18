package library

import (
	"encoding/base64"
	"html"
	"net/url"
	"regexp"
	"strings"

	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"gorm.io/gorm"
)

// 清理时保留所有可见性下的引用，包括跨文档引用和首屏 HTML 中仍在使用的对象。
func referencedAssets(db *gorm.DB, userID int64, assets []dogecloud.Asset) (map[string]bool, error) {
	used := make(map[string]bool)
	if len(assets) == 0 {
		return used, nil
	}
	index := indexAssetNames(assets)
	rows, err := db.Raw(`SELECT d.content, coalesce(d.html, '') FROM documents d
		JOIN books b ON b.id = d.book_id WHERE b.user_id = ?
		UNION ALL SELECT cover, '' FROM categories WHERE user_id = ?
		UNION ALL SELECT cover, '' FROM books WHERE user_id = ?
		UNION ALL SELECT avatar, banner FROM users WHERE id = ?
		UNION ALL SELECT icon, banner FROM site_settings WHERE ? = 1`,
		userID, userID, userID, userID, userID).Rows()
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var source, rendered string
		if err := rows.Scan(&source, &rendered); err != nil {
			return nil, err
		}
		index.mark(source, used)
		index.mark(rendered, used)
	}
	return used, rows.Err()
}

// 用指纹长度的前缀定位候选，再核对完整对象名。旧链接对整个对象名做了 Base64URL 编码。
const referencePrefixLen = 22

type assetReference struct{ ref, name string }
type assetNameIndex map[string][]assetReference

func indexAssetNames(assets []dogecloud.Asset) assetNameIndex {
	index := make(assetNameIndex, 2*len(assets))
	for _, asset := range assets {
		name := asset.Name
		if !dogecloud.ValidObjectName(name) {
			continue
		}
		for _, ref := range []string{name, base64.RawURLEncoding.EncodeToString([]byte(name))} {
			key := ref[:referencePrefixLen]
			index[key] = append(index[key], assetReference{ref, name})
		}
	}
	return index
}

var pathEscapes = regexp.MustCompile(`(?:%[[:xdigit:]]{2})+`)

func (index assetNameIndex) mark(text string, used map[string]bool) {
	// 手填直链里的 &copy 等可能是文件名的一部分，原文和 HTML 解码后的路径都要检查。
	index.markPath(text, used)
	if decoded := html.UnescapeString(text); decoded != text {
		index.markPath(decoded, used)
	}
}

func (index assetNameIndex) markPath(text string, used map[string]bool) {
	index.match(text, used)
	// 正文中的普通百分号不能让同一篇中的合法转义失效。路径中的加号也要原样保留。
	if strings.Contains(text, "%") {
		text = pathEscapes.ReplaceAllStringFunc(text, func(s string) string {
			decoded, _ := url.PathUnescape(s)
			return decoded
		})
		index.match(text, used)
	}
}

func (index assetNameIndex) match(text string, used map[string]bool) {
	// 站内地址和 CDN 直链用 / 分隔，封面还有独立的随机前缀和点号。
	// 不依赖 Markdown 语法或文件名后的标点，宁可保留代码示例等有歧义的引用。
	for {
		i := strings.IndexAny(text, "/.")
		if i < 0 || len(text)-i-1 < referencePrefixLen {
			return
		}
		text = text[i+1:]
		for _, entry := range index[text[:referencePrefixLen]] {
			if strings.HasPrefix(text, entry.ref) {
				used[entry.name] = true
			}
		}
	}
}
