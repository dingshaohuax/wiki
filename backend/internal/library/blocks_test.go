package library

import (
	"strings"
	"testing"
)

func TestBlockMarkers(t *testing.T) {
	const id = "aaaaaaaa-1111-4111-8111-111111111111"
	const marker = ":::secret{" + id + "}"
	const text = "行内 " + marker + "\n" + marker + " 后文\n:::secret{UUID}\n:::secret{AAAAAAAA-1111-4111-8111-111111111111}"
	const repeated = "\t " + marker + " \t\r\n" + text + "\n" + marker
	if got := stripBlockMarkers(repeated); got != "\r\n"+text+"\n" {
		t.Errorf("剥离占位符时误改了正文或换行：%q", got)
	}
	if got, _ := documentPreview(strings.Repeat(" ", 16360) + marker + "\n后文"); got != "" {
		t.Errorf("摘要截断时泄露了部分加密块引用：%q", got)
	}
	validate := func(content string, blocks ...BlockDraft) error {
		return validateBlocks(EditDocument{DocumentDraft: DocumentDraft{Content: content}, Blocks: blocks})
	}
	if err := validate(text); err != nil {
		t.Fatalf("普通文字被识别为占位符：%v", err)
	}
	block := BlockDraft{ID: id, Permission: "hidden", Content: text}
	if validate(repeated, block) == nil {
		t.Error("允许重复引用同一块")
	}
	if validate(marker) == nil {
		t.Error("允许未提供块内容的占位符")
	}
	if err := validate(marker, block); err != nil {
		t.Errorf("拒绝了合法的占位符：%v", err)
	}
	block.Content = marker
	if validate(marker, block) == nil {
		t.Error("允许块内嵌套占位符")
	}
}

func TestBlockMarkdown(t *testing.T) {
	const first = "aaaaaaaa-1111-4111-8111-111111111111"
	const second = "bbbbbbbb-2222-4222-8222-222222222222"
	const marker = ":::secret{" + first + "}"
	const another = ":::secret{" + second + "}"
	const inner = ":::tip\r\n提示\r\n:::\r\n\n   :::: \n"
	const full = `:::::secret{id="` + first + `"}` + "\r\n" + inner + "\r\n:::::"
	const shell = `:::secret{id="` + second + `"}` + "\n\n:::"
	const source = "- 列表\r\n \t" + marker + "\t \r\n" + another + "\n> 引用"
	render := func(id, newline string) (string, bool) {
		body := ""
		if id == first {
			body = inner
		}
		return blockContainer(id, body, newline), true
	}
	hidden := func(_, _ string) (string, bool) { return "", false }
	if got := replaceBlockMarkers("上文\r\n\r\n"+marker+"\r\n\r\n"+another+"\r\n\r\n下文", hidden); got != "上文\r\n\r\n下文" {
		t.Fatalf("隐藏块不应留下多余空段落：%q", got)
	}
	got := replaceBlockMarkers(source, render)
	if want := "- 列表\r\n\r\n" + full + "\r\n\n" + shell + "\n\n> 引用"; got != want {
		t.Fatalf("容器围栏或换行不正确：%q，应为 %q", got, want)
	}
	if want := strings.Replace(strings.Replace(got, full, "", 1), shell, "", 1); duplicateContent(source) != want {
		t.Fatalf("副本与移除可见容器的结果不一致：%q", duplicateContent(source))
	}
	const code = "~~~markdown\r\n" + full + "\r\n\\:::secret{" + first + "}\r\n~~~"
	if got := replaceBlockMarkers(code, render); got != code || (Document{Content: code}).HasBlockReferences() {
		t.Fatalf("将普通代码中的容器示例当成了引用：%q", got)
	}
	if got := replaceBlockMarkers("> 引用\r\n"+marker, render); got != "> 引用\r\n\r\n"+full {
		t.Fatalf("文末引用未延续原换行：%q", got)
	}
}
