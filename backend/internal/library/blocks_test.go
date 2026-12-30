package library

import "testing"

func TestBlockMarkers(t *testing.T) {
	const id = "aaaaaaaa-1111-4111-8111-111111111111"
	const marker = ":::secret{" + id + "}"
	const text = "行内 " + marker + "\n" + marker + " 后文\n:::secret{UUID}\n:::secret{AAAAAAAA-1111-4111-8111-111111111111}"
	const repeated = "\t " + marker + " \t\r\n" + text + "\n" + marker
	if got := stripBlockMarkers(repeated); got != "\r\n"+text+"\n" {
		t.Errorf("剥离占位符时误改了正文或换行：%q", got)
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
