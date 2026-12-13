package library

import (
	"strings"
	"testing"
)

func TestDocumentExcerpt(t *testing.T) {
	for input, want := range map[string]string{
		"# 入门\r\n\r\n用 [Go](https://go.dev) 写 **第一个** `程序`。\n下一行\n\n第二段": "用 Go 写 第一个 程序。 下一行",
		"![封面](cover.png)\n\n```go\nfunc main() {}\n```\n\n> 一段说明":       "一段说明",
		"# 只有标题\n\n```\n未结束的代码块":                                         "",
		strings.Repeat("文", 121):                                         strings.Repeat("文", 120) + "…",
	} {
		if got, _ := documentPreview(input); got != want {
			t.Errorf("documentPreview(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestDocumentPreviewImages(t *testing.T) {
	for _, test := range []struct{ markdown, image string }{
		{"正文", ""},
		{`<img data-src="/unused.png" src="/real.png" />`, "/real.png"},
		{"![图](https://example.org/a.png)\n![](/b.jpg)", "https://example.org/a.png"},
		{"![图](<https://example.org/a (2).png> \"插图\")", "https://example.org/a (2).png"},
		{`<img src="/a.png?w=100&amp;h=60" width="50%" />`, "/a.png?w=100&h=60"},
		{"<!-- ![](/comment) -->\n```md\n![](/sample)\n```\n`![](/code)`\n![](/real)", "/real"},
		{"![](javascript:alert) ![](data:image/png,xx) ![](https://name:password@example.org/x)", ""},
	} {
		if _, got := documentPreview(test.markdown); got != test.image {
			t.Errorf("documentPreview(%q) image = %q, want %q", test.markdown, got, test.image)
		}
	}
}
