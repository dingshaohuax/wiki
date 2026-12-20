package library

import (
	"encoding/base64"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
)

func TestCoverOwner(t *testing.T) {
	for _, id := range []int64{1, 2, 123} {
		link := coverLink(bookCover, "sample.png", id)
		owner, name := splitCover(strings.TrimPrefix(link, assetPrefix+bookCover+"/"))
		if owner != id || name != "sample.png" {
			t.Fatalf("invalid cover link for user %d: %s", id, link)
		}
	}
	for _, ref := range []string{"ABC.file", "0-ABC.file", "01-ABC.file", "1-.file"} {
		if owner, _ := splitCover(ref); owner != 0 {
			t.Errorf("accepted invalid cover %q", ref)
		}
	}
}

func TestCoverImageTypes(t *testing.T) {
	const svg = "\xef\xbb\xbf" + `<?xml version="1.0" encoding="UTF-8"?>
	<!-- 导出的图标没有固定尺寸 -->
	<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 8000 8000">
		<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>图标</dc:title></metadata>
		<defs><linearGradient id="sky"><stop stop-color="blue"/></linearGradient></defs>
		<style><![CDATA[.sky { fill: url("#sky") }]]></style>
		<path id="shape" class="sky" d="M1 1h2v2Z"/><use xlink:href="#shape" fill="url(#sky)"/>
		<animate attributeName="opacity" values="0;1" dur="1s"/>
		<image href="badge.png"/><script/>
	</svg>`
	if got, err := validateCoverImage([]byte(svg)); got != "image/svg+xml" || err != nil {
		t.Fatalf("应接受有文件内引用的 SVG，得到 %q, %v", got, err)
	}
	if _, err := validateCoverImage([]byte(svg + strings.Repeat(" ", dogecloud.MaxCoverSize))); err == nil {
		t.Fatal("SVG 仍须遵守封面体积限制")
	}
	for want, encoded := range map[string]string{
		"image/png":  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
		"image/webp": "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
	} {
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := validateCoverImage(data); got != want || err != nil {
			t.Errorf("应识别 %q，得到 %q, %v", want, got, err)
		}
	}
}

func TestInvalidSVGCovers(t *testing.T) {
	const start = `<svg xmlns="http://www.w3.org/2000/svg">`
	const empty = start + `</svg>`
	for _, input := range []string{
		`<html/>`, start, empty + empty, empty + "text", `<svg><path></svg>`, `<!-- 只有注释 -->`,
	} {
		if got, err := validateCoverImage([]byte(input)); err == nil || got != "" {
			t.Errorf("不应接受 %q 作为封面，得到 %q, %v", input, got, err)
		}
	}
}
