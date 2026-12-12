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
		if got := documentExcerpt(input); got != want {
			t.Errorf("documentExcerpt(%q) = %q, want %q", input, got, want)
		}
	}
}
