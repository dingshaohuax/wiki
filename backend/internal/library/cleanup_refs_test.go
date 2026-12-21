package library

import (
	"encoding/base64"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
)

func TestAssetReferences(t *testing.T) {
	const prefix = "ungWv48Bz-pBQUDeXa4iIw_20261215-173025_"
	const name = prefix + "文档 + (初版)%20#&?.pdf"
	const other = prefix + "同指纹的另一个文件.pdf"
	index := indexAssetNames([]dogecloud.Asset{{Name: name}, {Name: other}})
	encoded := dogecloud.EscapeName(name)
	for test, text := range map[string]string{
		"附件":     "进度 50% [下载](/api/assets/doc-99/" + encoded + "/download)",
		"手册封面":   "https://wiki.example/api/assets/book-cover/1-AAA222." + encoded,
		"分类封面":   "/api/assets/category-cover/1-BBB333." + encoded,
		"跨文档":    "![来自其他文档](../api/assets/doc-2/" + encoded + ")",
		"站点图标":   "/api/assets/site-icon/1-ABC." + encoded,
		"头像":     "/api/assets/profile-avatar/2-ABC." + encoded,
		"个人横幅":   "/api/assets/profile-banner/2-ABC." + encoded,
		"转义路径":   "![](" + strings.ReplaceAll("/api/assets/doc-99/"+encoded, "/", "\\/") + ")",
		"小写转义":   `<img src="/api/assets/doc-1/` + strings.ReplaceAll(encoded, "%E6", "%e6") + `">`,
		"代码示例":   "`/api/assets/doc-1/" + encoded + "`",
		"CDN 直链": "https://cdn.example/users/1/assets/" + encoded + "?auth_key=123",
		"原文路径":   "/users/1/assets/" + name,
		"手写链接":   "/users/1/assets/" + prefix + "文档 + (初版)%2520%23&amp;%3F.pdf",
	} {
		t.Run(test, func(t *testing.T) {
			used := make(map[string]bool)
			index.mark(text, used)
			if !used[name] || len(used) != 1 {
				t.Fatalf("未准确识别对象，得到 %v", used)
			}
		})
	}
}

func TestIgnoreInvalidAssetReferences(t *testing.T) {
	const name = "ungWv48Bz-pBQUDeXa4iIw_20261215-173025_cover.png"
	index := indexAssetNames([]dogecloud.Asset{{Name: name}})
	encoded := base64.RawURLEncoding.EncodeToString([]byte(name))
	for _, link := range []string{
		"/api/assets/doc-2/" + encoded,
		"/api/assets/book-cover/1-ABC." + encoded,
		"/api/assets/book-cover/ABC." + name,
		"/assets/" + name,
	} {
		used := make(map[string]bool)
		index.mark(link, used)
		if used[name] {
			t.Errorf("无效地址被当作当前附件引用 %s", link)
		}
	}
}

func TestAssetReferencesMixedEscaping(t *testing.T) {
	const prefix = "ungWv48Bz-pBQUDeXa4iIw_20261215-173025_"
	const name = prefix + "a &copy.png"
	index := indexAssetNames([]dogecloud.Asset{{Name: name}})
	for _, path := range []string{"a%20&copy.png", "a%20&amp;copy.png"} {
		used := make(map[string]bool)
		index.mark("https://cdn.example/users/1/assets/"+prefix+path, used)
		if !used[name] {
			t.Errorf("未识别手填直链 %q", path)
		}
	}
}

func TestMultipleAssetReferences(t *testing.T) {
	const prefix = "RBNvo1WzZ4oRRq0W9-hkng_20261215-173025_"
	const a, b, unused = prefix + "a.jpg", prefix + "中文.png", prefix + "c.txt"
	index := indexAssetNames([]dogecloud.Asset{{Name: a}, {Name: b}, {Name: unused}})
	used := make(map[string]bool)
	index.mark("/api/assets/doc-1/"+a+" /api/assets/doc-2/"+a+" /users/1/assets/"+b+" /users/1/assets/"+prefix+"c /", used)
	if !used[a] || !used[b] || len(used) != 2 {
		t.Fatalf("引用应按完整对象名去重，得到 %v", used)
	}
}
