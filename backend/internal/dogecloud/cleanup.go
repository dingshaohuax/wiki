package dogecloud

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
)

// 管理页只能选择其他用户的匿名对象。删除前按目录重新计算，令牌不能当作文件名。
func (c *Client) CleanupID(name string) string {
	if c.prefix == userDirectory(1) {
		return name
	}
	mac := hmac.New(sha256.New, []byte(c.secretKey))
	io.WriteString(mac, "cleanup:"+c.prefix+name)
	return "private:" + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func TotalBytes(files []Asset) int64 {
	var used int64
	for _, file := range files {
		used += file.Size
	}
	return used
}

// ListAssets 仅列出 Wiki 上传的正常文件。整次扫描成功后才返回，配额和清理共用同一份统计。
func (c *Client) ListAssets(ctx context.Context) ([]Asset, error) {
	var assets []Asset
	seen := make(map[string]bool)
	after := ""
	for {
		page, err := c.list(ctx, c.prefix, after, 1000)
		if err != nil {
			return nil, err
		}
		for _, file := range page.Data.Files {
			name, ok := strings.CutPrefix(file.Key, c.prefix)
			if !ok || (file.Type != "" && file.Type != "file") {
				continue
			}
			modified, valid := ObjectTime(name)
			if !valid || file.check() != nil || file.PutTime < 0 {
				continue
			}
			if seen[name] {
				return nil, huma.Error502BadGateway("多吉云返回了重复的文件")
			}
			seen[name] = true

			// putTime 从 Unix 纪元起按 100 纳秒计，保护期从较晚的上传时间算起。
			if file.PutTime > 0 {
				put := time.Unix(file.PutTime/10_000_000, file.PutTime%10_000_000*100).In(beijing)
				if put.After(modified) {
					modified = put
				}
			}
			assets = append(assets, Asset{Name: name, Size: file.Fsize, ContentType: file.MimeType, ModifiedAt: modified})
		}
		after = page.Data.Continue
		if after == "" {
			return assets, nil
		}
	}
}

// MaxDeleteBatch 限制单次删除的对象数，多吉云只返回整批的删除结果。
const MaxDeleteBatch = 100

// DeleteAssets 只接收完整的 Wiki 文件名，目录和存储空间不能由调用方指定。
func (c *Client) DeleteAssets(ctx context.Context, names []string) error {
	if len(names) == 0 || len(names) > MaxDeleteBatch {
		return huma.Error422UnprocessableEntity("清理文件数量无效")
	}
	keys := make([]string, len(names))
	seen := make(map[string]bool, len(names))
	for i, name := range names {
		if !ValidObjectName(name) || seen[name] {
			return huma.Error422UnprocessableEntity("清理文件名无效或重复")
		}
		seen[name] = true
		keys[i] = c.prefix + name
	}
	body, err := json.Marshal(keys)
	if err != nil {
		return err
	}
	query := url.Values{"bucket": {c.bucket}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		"https://api.dogecloud.com/oss/file/delete.json?"+query.Encode(), bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	_, err = c.do(req, body)
	return err
}
