package library

import "testing"

func TestBlockMarkers(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	const legacy = ":::wiki-block{" + id + "}"
	const current = ":::secret{" + id + "}"
	const text = "行内 " + legacy + "\n" + current + " 后文\n:::wiki-block{示例}\n:::secret{UUID}"
	const mixed = "\t " + legacy + " \t\r\n" + text + "\n" + current
	const want = "\t " + current + " \t\r\n" + text + "\n" + current
	if got := normalizeBlockMarkers(mixed); got != want {
		t.Errorf("规范化占位符时误改了正文或空白：%q", got)
	}
	if got := stripBlockMarkers(mixed); got != "\r\n"+text+"\n" {
		t.Errorf("未正确剥离新旧占位符：%q", got)
	}
	validate := func(content string, blocks ...BlockDraft) error {
		return validateBlocks(EditDocument{DocumentDraft: DocumentDraft{Content: content}, Blocks: blocks})
	}
	if err := validate(text); err != nil {
		t.Fatalf("普通文字被识别为占位符：%v", err)
	}
	block := BlockDraft{ID: id, Permission: "hidden", Content: text}
	if validate(mixed, block) == nil {
		t.Error("允许新旧占位符重复引用同一块")
	}
	for _, marker := range []string{legacy, current} {
		if validate(marker) == nil {
			t.Errorf("允许未提供块内容的占位符 %q", marker)
		}
		if err := validate(marker, block); err != nil {
			t.Errorf("拒绝了合法的占位符 %q：%v", marker, err)
		}
		nested := block
		nested.Content = marker
		if validate(current, nested) == nil {
			t.Errorf("允许块内嵌套占位符 %q", marker)
		}
	}
}
