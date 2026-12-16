package library

import (
	"bytes"
	"encoding/xml"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	_ "golang.org/x/image/webp"
)

// 新上传和查重复用的封面都按文件内容判断类型。HTTP 嗅探会将 SVG 识别为普通文本或 XML。
func validateCoverImage(data []byte) (string, error) {
	if len(data) > dogecloud.MaxCoverSize {
		return "", huma.Error413RequestEntityTooLarge("封面图片不能超过 5 MiB")
	}
	raw := bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	if bytes.HasPrefix(bytes.TrimLeft(raw, " \r\n\t"), []byte("<")) {
		if !validCoverSVG(raw) {
			return "", huma.Error422UnprocessableEntity("请选择有效的 SVG 图片")
		}
		return "image/svg+xml", nil
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return "", huma.Error422UnprocessableEntity("请选择有效的 JPG、PNG、GIF、静态 WebP 或 SVG 图片")
	}
	if int64(config.Width)*int64(config.Height) > 20_000_000 {
		return "", huma.Error422UnprocessableEntity("封面图片不能超过 2000 万像素")
	}
	if _, _, err := image.Decode(bytes.NewReader(data)); err != nil {
		return "", huma.Error422UnprocessableEntity("封面图片损坏，请重新选择")
	}
	return "image/" + format, nil
}

// 只检查 XML 是否有且仅有一个 svg 根元素，保留导出工具写入的声明、元数据和图形内容。
func validCoverSVG(data []byte) bool {
	decoder := xml.NewDecoder(bytes.NewReader(data))
	found := false
	for {
		token, err := decoder.Token()
		if err != nil {
			return err == io.EOF && found
		}
		switch t := token.(type) {
		case xml.StartElement:
			if found || t.Name.Local != "svg" || decoder.Skip() != nil {
				return false
			}
			found = true
		case xml.CharData:
			if len(bytes.TrimSpace(t)) != 0 {
				return false
			}
		}
	}
}
