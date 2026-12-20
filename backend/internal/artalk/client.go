// Package artalk 读取公开互动数据并管理评论，登录凭证和令牌均不发给浏览器。
package artalk

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/platform/validate"
)

type Client struct {
	Site    string
	Server  string
	login   map[string]string
	mu      sync.Mutex
	token   string
	statsMu sync.Mutex
	stats   map[string]Counts
	expires time.Time
}

func (c *Client) CanManage() bool {
	return c != nil && c.login["password"] != ""
}

func FromEnv() (*Client, error) {
	server := strings.TrimSpace(os.Getenv("ARTALK_SERVER"))
	if server == "" {
		return nil, nil
	}
	u := validate.Origin(server)
	if u == nil {
		return nil, errors.New("ARTALK_SERVER 应填写公开的 http(s) 域名和可选端口")
	}
	site := cmp.Or(strings.TrimSpace(os.Getenv("ARTALK_SITE")), "Wiki")
	name := strings.TrimSpace(os.Getenv("ARTALK_ADMIN_NAME"))
	email := strings.TrimSpace(os.Getenv("ARTALK_ADMIN_EMAIL"))
	password := os.Getenv("ARTALK_ADMIN_PASSWORD")
	if name != "" || email != "" || password != "" {
		if !validate.Email(email) || password == "" {
			return nil, errors.New("评论管理需要 ARTALK_ADMIN_EMAIL 和 ARTALK_ADMIN_PASSWORD")
		}
		if host := u.Hostname(); u.Scheme != "https" && host != "localhost" && host != "127.0.0.1" && host != "::1" {
			return nil, errors.New("远程评论管理需要 HTTPS")
		}
	}
	return New(u.Scheme+"://"+u.Host, site, name, email, password), nil
}

func New(server, site, name, email, password string) *Client {
	return &Client{
		Site:   site,
		Server: server,
		login:  map[string]string{"name": name, "email": email, "password": password},
	}
}

var httpClient = &http.Client{
	Timeout: 8 * time.Second,
	// 禁止重定向时把登录请求体或管理令牌带到其他地址。
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (c *Client) request(ctx context.Context, method, path, token string, data, out any) error {
	var body bytes.Buffer
	if data != nil {
		if err := json.NewEncoder(&body).Encode(data); err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, c.Server+"/api/v2"+path, &body)
	if err != nil {
		return err
	}
	if data != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return huma.Error502BadGateway("无法连接评论服务，请稍后重试")
	}
	defer res.Body.Close()
	// 错误响应可能包含账号信息，不向前端转发。
	switch res.StatusCode {
	case http.StatusOK:
		if json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(out) == nil {
			return nil
		}
	case http.StatusNotFound:
		return huma.Error404NotFound("评论不存在或已不可见")
	case http.StatusUnauthorized, http.StatusForbidden:
		return errLogin
	}
	return huma.Error502BadGateway("评论服务请求失败，请稍后重试")
}

var errLogin = huma.Error502BadGateway("评论管理认证失败，请检查 Artalk 管理员配置")

func (c *Client) accessToken(ctx context.Context, expired string) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.token != "" && c.token != expired {
		return c.token, nil
	}
	var result struct {
		Token string
		User  struct {
			Admin bool `json:"is_admin"`
		}
	}
	if err := c.request(ctx, "POST", "/user/access_token", "", c.login, &result); err != nil {
		return "", err
	}
	if result.Token == "" || !result.User.Admin {
		return "", errLogin
	}
	c.token = result.Token
	return c.token, nil
}

// 只回写 Artalk PUT 要求的字段，保留作者、回复关系和审核状态。
type Comment struct {
	ID        int64  `json:"id"`
	Site      string `json:"site_name"`
	Page      string `json:"page_key"`
	Content   string `json:"content"`
	ReplyTo   int64  `json:"rid"`
	Collapsed bool   `json:"is_collapsed"`
	Pending   bool   `json:"is_pending"`
	Pinned    bool   `json:"is_pinned"`
}

func (c *Client) comment(ctx context.Context, id int64, method string, data, out any) error {
	path := "/comments/" + strconv.FormatInt(id, 10)
	token, err := c.accessToken(ctx, "")
	if err != nil {
		return err
	}
	// 仅在明确拒绝授权时重新登录一次，超时后不重复执行写操作。
	if err = c.request(ctx, method, path, token, data, out); err != errLogin {
		return err
	}
	token, err = c.accessToken(ctx, token)
	if err != nil {
		return err
	}
	return c.request(ctx, method, path, token, data, out)
}

func (c *Client) Get(ctx context.Context, id int64) (Comment, error) {
	var result struct{ Comment Comment }
	err := c.comment(ctx, id, "GET", nil, &result)
	return result.Comment, err
}

func (c *Client) Update(ctx context.Context, comment Comment) error {
	return c.comment(ctx, comment.ID, "PUT", comment, &struct{}{})
}

func (c *Client) Delete(ctx context.Context, id int64) error {
	return c.comment(ctx, id, "DELETE", nil, &struct{}{})
}
