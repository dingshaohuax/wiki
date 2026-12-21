package dogecloud

import (
	"context"
	"crypto/hmac"
	"crypto/md5"
	"crypto/sha1"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

type transport func(*http.Request) (*http.Response, error)

func (send transport) RoundTrip(req *http.Request) (*http.Response, error) { return send(req) }

func reply(body string) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
}

const directory = "users/1/assets/"

func testClient(t *testing.T) *Client {
	t.Helper()
	t.Setenv("DOGECLOUD_ACCESS_KEY", "access")
	t.Setenv("DOGECLOUD_SECRET_KEY", "secret")
	t.Setenv("DOGECLOUD_BUCKET", "wiki")
	t.Setenv("DOGECLOUD_CDN_AUTH_KEY", "test-auth-key")
	t.Setenv("DOGECLOUD_PUBLIC_URL", "https://cdn.example.com/")
	client := FromEnv()
	if client == nil {
		t.Fatal("未启用上传")
	}
	return client
}

func TestRejectUnsignedCDN(t *testing.T) {
	testClient(t)
	for _, invalid := range []string{
		"https://name:password@cdn.example.com/", "https://oss.dogecdn.com",
		"https://bucket.oss.dogecdn.com", "https://sub.bucket.OSS.DOGECDN.COM.:443/",
	} {
		t.Setenv("DOGECLOUD_PUBLIC_URL", invalid)
		if FromEnv() != nil {
			t.Fatalf("不应接受地址 %s", invalid)
		}
	}
	t.Setenv("DOGECLOUD_PUBLIC_URL", "https://cdn.example.com/")
	t.Setenv("DOGECLOUD_CDN_AUTH_KEY", " ")
	if FromEnv() != nil {
		t.Fatal("缺少 CDN 密钥时不应提供公开链接")
	}
}

const (
	hash = "CxvD6kcUTEk7olCdAWjWhA" // SHA-256("\x00test\xff") 的前 16 字节
	file = "\x00test\xff"
	miss = `{"code":200,"data":{"files":[]}}`
)

func TestObjectKey(t *testing.T) {
	client := testClient(t)
	now := time.Date(2026, 12, 15, 16, 5, 6, 0, time.UTC)
	for _, filename := range []string{"download.jpeg", "源码.tar.gz", "README"} {
		if key := client.objectKey(hash, now, filename); key != "users/1/assets/"+hash+"_20261216-000506_"+filename {
			t.Errorf("文件路径未保留指纹、北京时间与原名：%q", key)
		}
	}
}

func TestUpload(t *testing.T) {
	client := testClient(t)
	const name = "示例 + #1 (100%).PNG"
	const prefix = "users/1/assets/" + hash + "_"
	var key string
	client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		query := req.URL.Query()
		mac := hmac.New(sha1.New, []byte("secret"))
		io.WriteString(mac, req.URL.RequestURI()+"\n")
		if req.Header.Get("Authorization") != "TOKEN access:"+hex.EncodeToString(mac.Sum(nil)) ||
			req.URL.Scheme != "https" || req.URL.Host != "api.dogecloud.com" || query.Get("bucket") != "wiki" {
			t.Fatalf("签名或地址有误 %s %s", req.Method, req.URL)
		}
		if req.Method == "GET" {
			if req.URL.Path != "/oss/file/list.json" || query.Get("prefix") != prefix || query.Get("limit") != "1" {
				t.Fatalf("未按指纹查询单个对象 %s", req.URL)
			}
			if key != "" {
				return reply(fmt.Sprintf(`{"code":200,"data":{"files":[{"key":%q,"fsize":6,"mimeType":"image/png","status":0}]}}`, key))
			}
			return reply(miss)
		}
		if key != "" {
			t.Fatal("重复上传")
		}
		key = query.Get("key")
		if req.Method != "PUT" || req.URL.Path != "/oss/upload/put.json" ||
			!strings.HasPrefix(key, prefix) || !strings.HasSuffix(key, "_"+name) {
			t.Fatalf("上传地址有误 %s %s", req.Method, req.URL)
		}
		disposition, params, err := mime.ParseMediaType(req.Header.Get("Content-Disposition"))
		data, readErr := io.ReadAll(req.Body)
		if err != nil || disposition != "inline" || params["filename"] != name || req.Header.Get("Content-Type") != "image/png" ||
			readErr != nil || string(data) != file || req.ContentLength != int64(len(file)) {
			t.Fatal("上传文件或元数据有误")
		}
		return reply(fmt.Sprintf(`{"code":200,"data":{"bucket":"wiki","key":%q}}`, key))
	})
	first, err := client.Upload(t.Context(), name, "image/png", "", []byte(file), 0)
	if err != nil {
		t.Fatal(err)
	}
	if first.Reused || !ValidObjectName(first.Name) || first.Name != strings.TrimPrefix(key, directory) {
		t.Fatalf("应保留完整的存储文件名 %q", first.Name)
	}
	start := time.Now().Unix()
	link, err := client.SignedURL(first.Name)
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "https" || u.Host != "cdn.example.com" || u.Path != "/"+key ||
		u.Fragment != "" || !strings.HasSuffix(u.EscapedPath(), "_%E7%A4%BA%E4%BE%8B%20%2B%20%231%20%28100%25%29.PNG") {
		t.Fatalf("附件地址有误 %q, %v", link, err)
	}
	checkSigned(t, u, start)
	if next, err := client.SignedURL(first.Name); err != nil || next == link {
		t.Fatal("同一文件再次签名应更换随机串")
	}
	again, err := client.Upload(t.Context(), "renamed.png", "image/png", "", []byte(file), 0)
	first.Reused = true
	if err != nil || again != first {
		t.Fatalf("改名后未复用原文件：%+v, %v", again, err)
	}
}

func TestUploadStorageLimit(t *testing.T) {
	client := testClient(t).ForUser(2)
	const prefix = "users/2/assets/"
	const key = prefix + hash + "_20200101-000000_first.txt"
	for _, tc := range []struct {
		name, lastPage string
		allow          bool
	}{
		{"列表不完整", `{"code":403}`, false},
		{"第二页超额", fmt.Sprintf(`{"code":200,"data":{"files":[{"key":%q,"fsize":1}]}}`, key+"2"), false},
		{"刚好用满", miss, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			puts := 0
			client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
				q := req.URL.Query()
				if req.Method == "PUT" {
					puts++
					cancel()
					if req.Context().Err() != nil {
						t.Fatal("写入期间断线不能提前放弃配额锁")
					}
					return reply(fmt.Sprintf(`{"code":200,"data":{"bucket":"wiki","key":%q}}`, q.Get("key")))
				}
				if q.Get("prefix") != prefix {
					return reply(miss)
				}
				if q.Get("continue") == key {
					return reply(tc.lastPage)
				}
				return reply(fmt.Sprintf(`{"code":200,"data":{"files":[{"key":%q,"fsize":9}],"continue":%q}}`, key, key))
			})
			_, err := client.Upload(ctx, "second.txt", "text/plain", "", []byte("x"), 10)
			if (err == nil) != tc.allow || (puts == 1) != tc.allow {
				t.Fatalf("预期可上传 %t，PUT %d 次，错误 %v", tc.allow, puts, err)
			}
		})
	}
}

func TestFindWithoutMimeType(t *testing.T) {
	client := testClient(t)
	for _, test := range []struct{ name, want string }{
		{"download.webp", "image/webp"},
		{"README", "application/octet-stream"},
	} {
		key := "users/1/assets/" + hash + "_20261215-191805_" + test.name
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			if req.Method != "GET" || req.URL.Path != "/oss/file/list.json" {
				t.Fatalf("不应额外请求文件或上传：%s %s", req.Method, req.URL.Path)
			}
			return reply(fmt.Sprintf(`{"code":200,"data":{"files":[{"key":%q,"fsize":5466,"class":0,"type":"file"}]}}`, key))
		})
		got, err := client.Find(t.Context(), hash)
		want := Asset{Name: strings.TrimPrefix(key, directory), Size: 5466, ContentType: test.want, Reused: true}
		if err != nil || got != want {
			t.Errorf("列表未提供 mimeType 时应复用 %s，得到 %+v, %v", test.name, got, err)
		}
	}
}

func TestExists(t *testing.T) {
	client := testClient(t)
	const name = hash + "_20261216-000506_示例 + #1 (100%).webp"
	const key = directory + name
	const hit = `{"key":"` + key + `","fsize":6,"status":0}`
	const backup = `{"key":"` + key + `.bak","fsize":6}`
	const other = `{"key":"users/1/assets/` + hash + `_20261216-000506_other.webp","fsize":6}`
	for _, test := range []struct {
		body      string
		found     bool
		wantError bool
	}{
		{miss, false, false},
		{`{"code":200,"data":{"files":[` + other + "," + backup + `]}}`, false, false},
		{`{"code":200,"data":{"files":[` + backup + "," + hit + `]}}`, true, false},
		{`{"code":200,"data":{"files":[{"key":"` + key + `","fsize":6,"status":1}]}}`, false, true},
		{`{"code":200,"data":{"files":[{"key":"` + key + `","fsize":0}]}}`, false, true},
		{`{"code":200,"data":{}}`, false, true},
		{`{"code":403,"msg":"secret"}`, false, true},
	} {
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			q := req.URL.Query()
			if req.Method != "GET" || req.URL.Path != "/oss/file/list.json" || q.Get("bucket") != "wiki" || q.Get("prefix") != key {
				t.Fatalf("应仅按完整对象名查询文件列表：%s %s", req.Method, req.URL)
			}
			return reply(test.body)
		})
		got, err := client.Exists(t.Context(), name)
		if got != test.found || (err != nil) != test.wantError {
			t.Errorf("错误判断文件是否存在：%s，得到 %v, %v", test.body, got, err)
		}
	}

	calls := 0
	client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			return reply(`{"code":200,"data":{"files":[` + backup + `],"continue":"` + key + `.bak"}}`)
		}
		if calls > 2 || req.URL.Query().Get("continue") != key+".bak" {
			t.Fatalf("分页查询地址有误：%s", req.URL)
		}
		return reply(`{"code":200,"data":{"files":[` + hit + `]}}`)
	})
	if found, err := client.Exists(t.Context(), name); !found || err != nil || calls != 2 {
		t.Fatalf("应查到下一页的原文件，得到 %v, %v", found, err)
	}
}

func TestInvalidHash(t *testing.T) {
	client := testClient(t)
	client.http.Transport = transport(func(*http.Request) (*http.Response, error) {
		t.Fatal("不应发送请求")
		return nil, nil
	})
	for _, invalid := range []string{"", "a", "../" + hash[:19], hash[:21] + "B", hash + "=="} {
		if _, err := client.Find(t.Context(), invalid); err == nil {
			t.Fatalf("接受了无效指纹 %q", invalid)
		}
	}
	if _, err := client.Upload(t.Context(), "a.webp", "image/webp", hash, []byte("fake"), 0); err == nil {
		t.Fatal("非 WebP 不能自行指定指纹")
	}
}

func TestStorageErrors(t *testing.T) {
	client := testClient(t)
	for _, body := range []string{
		`{"code":403,"msg":"secret"}`, "invalid", `{"code":200,"data":{}}`,
		`{"code":200,"data":{"files":[{"key":"other","fsize":6,"mimeType":"image/png","status":0}]}}`,
		`{"code":200,"data":{"files":[{"key":"users/1/assets/` + hash + `_20261216-000506_x","fsize":6,"mimeType":"image/png","status":1}]}}`,
	} {
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			if req.Method != "GET" {
				t.Fatal("查询失败不得继续上传")
			}
			return reply(body)
		})
		got, err := client.Upload(t.Context(), "demo.txt", "text/plain", "", []byte(file), 0)
		if err == nil || got.Name != "" || strings.Contains(err.Error(), "secret") {
			t.Fatalf("未妥善处理查询错误 %+v, %v", got, err)
		}
	}
	for _, body := range []string{`{"code":403,"msg":"secret"}`, `{"code":200,"data":{"bucket":"wiki","key":"other"}}`, "invalid"} {
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			if req.Method == "GET" {
				return reply(miss)
			}
			return reply(body)
		})
		got, err := client.Upload(t.Context(), "demo.txt", "text/plain", "", []byte(file), 0)
		if err == nil || got.Name != "" || strings.Contains(err.Error(), "secret") {
			t.Fatalf("未妥善处理上传错误 %+v, %v", got, err)
		}
	}
}

func TestConcurrentWebP(t *testing.T) {
	client := testClient(t)
	webp, err := base64.StdEncoding.DecodeString("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA")
	if err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		var puts int
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			if req.Method == "GET" {
				return reply(miss)
			}
			puts++
			time.Sleep(time.Second)
			key := req.URL.Query().Get("key")
			if !strings.HasPrefix(key, "users/1/assets/"+hash+"_") {
				t.Errorf("未使用原图指纹：%s", key)
			}
			return reply(fmt.Sprintf(`{"code":200,"data":{"bucket":"wiki","key":%q}}`, key))
		})
		results := make(chan Asset, 2)
		for _, name := range []string{"a.webp", "b.webp"} {
			go func() {
				got, err := client.Upload(t.Context(), name, "image/webp", hash, webp, 0)
				if err != nil {
					t.Error(err)
				}
				results <- got
			}()
		}
		a, b := <-results, <-results
		if puts != 1 || a.Name == "" || !a.Reused || a != b {
			t.Fatalf("并发未合并：%d PUT, %+v, %+v", puts, a, b)
		}
	})
}

func TestConcurrentUsers(t *testing.T) {
	type prefixKey struct{}
	client := testClient(t)
	if client.ForUser(0) != nil || client.ForUser(-1) != nil {
		t.Fatal("无效用户不能获得目录")
	}
	synctest.Test(t, func(t *testing.T) {
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			q := req.URL.Query()
			prefix := req.Context().Value(prefixKey{}).(string)
			if req.Method == "GET" {
				if q.Get("prefix") != prefix+hash+"_" {
					t.Errorf("查重目录有误：%s", req.URL)
				}
				return reply(miss)
			}
			time.Sleep(time.Second)
			key := q.Get("key")
			if !strings.HasPrefix(key, prefix+hash+"_") {
				t.Errorf("写入目录有误：%s", key)
			}
			return reply(fmt.Sprintf(`{"code":200,"data":{"bucket":"wiki","key":%q}}`, key))
		})
		var wg sync.WaitGroup
		for id, prefix := range map[int64]string{1: directory, 2: "users/2/assets/"} {
			wg.Go(func() {
				files := client.ForUser(id)
				ctx := context.WithValue(t.Context(), prefixKey{}, prefix)
				item, err := files.Upload(ctx, "demo.txt", "text/plain", "", []byte(file), 0)
				if err != nil || item.Reused || !ValidObjectName(item.Name) {
					t.Errorf("相同内容不能跨用户复用：%+v, %v", item, err)
				}
				link, err := files.SignedURL(item.Name)
				if err != nil || !strings.HasPrefix(link, "https://cdn.example.com/"+prefix+item.Name+"?") {
					t.Errorf("下载目录有误：%s, %v", link, err)
				}
			})
		}
		wg.Wait()
	})
}

func TestCancelFirstUpload(t *testing.T) {
	client := testClient(t)
	synctest.Test(t, func(t *testing.T) {
		first, cancel := context.WithCancel(t.Context())
		defer cancel()
		started := make(chan struct{})
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			if req.Method == "GET" {
				return reply(miss)
			}
			key := req.URL.Query().Get("key")
			if strings.HasSuffix(key, "_first.txt") {
				close(started)
				<-req.Context().Done()
				return nil, req.Context().Err()
			}
			return reply(fmt.Sprintf(`{"code":200,"data":{"bucket":"wiki","key":%q}}`, key))
		})
		go func() {
			if _, err := client.Upload(first, "first.txt", "text/plain", "", []byte(file), 0); err == nil {
				t.Error("首个请求应被取消")
			}
		}()
		<-started
		go func() {
			got, err := client.Upload(t.Context(), "second.txt", "text/plain", "", []byte(file), 0)
			if err != nil || !ValidObjectName(got.Name) || !strings.HasSuffix(got.Name, "_second.txt") {
				t.Errorf("等待者未独立完成上传：%+v, %v", got, err)
			}
		}()
		synctest.Wait()
		cancel()
		synctest.Wait()
	})
}

// https://docs.dogecloud.com/cdn/manual-auth-key.md
func TestCDNSignature(t *testing.T) {
	got := cdnSignature("/test/a.jpg", 1582638821, "HRtzwh43en96cih4ZBk67ePCU4esNPGx", "DogeCloudCDNTestDogeCloudCDNTest")
	if got != "1582638821-HRtzwh43en96cih4ZBk67ePCU4esNPGx-0-4a98a6d76ca0acc83469b68612551aa3" {
		t.Fatalf("签名与多吉云样例不一致：%q", got)
	}
}

func checkSigned(t *testing.T, u *url.URL, start int64) {
	t.Helper()
	auth := u.Query().Get("auth_key")
	fields := strings.Split(auth, "-")
	if u.RawQuery != "auth_key="+auth || len(fields) != 4 || fields[2] != "0" ||
		!regexp.MustCompile(`^[a-zA-Z0-9]{1,100}$`).MatchString(fields[1]) {
		t.Fatalf("鉴权字段格式有误 %q", auth)
	}
	expires, err := strconv.ParseInt(fields[0], 10, 64)
	if err != nil || expires < start+60 || expires > time.Now().Unix()+60 {
		t.Fatalf("签名过期时间有误 %d", expires)
	}
	raw := u.EscapedPath() + "-" + strings.Join(fields[:3], "-") + "-test-auth-key"
	if fmt.Sprintf("%x", md5.Sum([]byte(raw))) != fields[3] {
		t.Fatal("应使用实际发出的编码路径签名")
	}
}

func TestValidObjectName(t *testing.T) {
	client := testClient(t)
	client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		t.Fatal("无效文件名不得发出请求")
		return nil, nil
	})
	const prefix = "VcZND81vnV98goCThX4_3w_20261216-000506_"
	good := prefix + "示例+ #1_(100%).webp"
	if !ValidObjectName(good) {
		t.Fatal("指纹或文件名可包含下划线及 URL 特殊字符")
	}
	for _, bad := range []string{
		"", "bad+", good + "\n", "users/1/assets/" + prefix + "x",
		prefix, prefix + ".", prefix + "..", prefix + "../x", prefix + "\\x",
		prefix + "a\rb", prefix + "\x00", prefix + "\xff", prefix + strings.Repeat("a", 256),
		hash + "_20269999-000506_a", strings.Repeat("A", 21) + "B_20261216-000506_x",
	} {
		if link, err := client.SignedURL(bad); ValidObjectName(bad) || err == nil || link != "" {
			t.Fatalf("接受了无效文件名: %q", bad)
		}
		if data, err := client.ReadCover(t.Context(), bad); err == nil || len(data) != 0 {
			t.Fatal("不应读取无效文件名")
		}
		if found, err := client.Exists(t.Context(), bad); err == nil || found {
			t.Fatal("不应查询无效文件名")
		}
	}
}

func TestReadAssetLimit(t *testing.T) {
	client := testClient(t)
	const name = hash + "_20261216-000506_demo.bin"
	data := strings.Repeat("x", MaxSize+1)
	start := time.Now().Unix()
	for _, test := range []struct {
		length int64
		bytes  int
		ok     bool
	}{
		{MaxSize, MaxSize, true},
		{MaxSize + 1, 1, false},
		{-1, MaxSize + 1, false},
		{-1, 0, false},
	} {
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			checkSigned(t, req.URL, start)
			return &http.Response{
				StatusCode: http.StatusOK, ContentLength: test.length,
				Body: io.NopCloser(strings.NewReader(data[:test.bytes])),
			}, nil
		})
		got, err := client.ReadAsset(t.Context(), name)
		if (err == nil) != test.ok || (test.ok && len(got) != test.bytes) || (!test.ok && got != nil) {
			t.Fatalf("附件大小限制异常：%+v，得到 %d 字节，错误 %v", test, len(got), err)
		}
	}
}

func TestReadSignedCover(t *testing.T) {
	client := testClient(t)
	const name = "封面 #1 +（%？）.webp"
	key := client.objectKey(hash, time.Now(), name)
	storedName := strings.TrimPrefix(key, directory)
	start := time.Now().Unix()
	client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodGet || req.URL.Host != "cdn.example.com" || req.URL.Path != "/"+key ||
			req.Header.Get("Cookie") != "" || req.Header.Get("Authorization") != "" {
			t.Fatalf("封面读取请求有误 %s %s", req.Method, req.URL)
		}
		checkSigned(t, req.URL, start)
		return reply(file)
	})
	got, err := client.ReadCover(t.Context(), storedName)
	if err != nil || string(got) != file {
		t.Fatalf("封面读取失败 %v %v", got, err)
	}
	for _, status := range []int{302, 403, 404, 500, 200} {
		var count int
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			count++
			if count != 1 || req.URL.Host != "cdn.example.com" || req.URL.Query().Get("auth_key") == "" {
				t.Fatal("不应跟随跳转或回退到公开地址")
			}
			body := "secret"
			if status == 200 {
				body = strings.Repeat("x", (5<<20)+1)
			}
			return &http.Response{
				StatusCode: status, Header: http.Header{"Location": {"https://other.example.com/secret"}},
				Body: io.NopCloser(strings.NewReader(body)), ContentLength: -1,
			}, nil
		})
		if data, err := client.ReadCover(t.Context(), storedName); err == nil || data != nil || strings.Contains(err.Error(), "secret") {
			t.Fatalf("异常响应未被拒绝：%d %v", status, err)
		}
	}
}

func TestFindExported(t *testing.T) {
	client := testClient(t)
	const name = hash + "_20261216-000506_image.webp"
	webp := []byte("exported webp bytes")
	client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		if req.Method != "GET" {
			t.Fatalf("预查不能写入云端")
		}
		if req.URL.Host == "cdn.example.com" && req.URL.Path == "/users/1/assets/"+name {
			return reply(string(webp))
		}
		if req.URL.Query().Get("prefix") == directory+hash+"_" {
			return reply(fmt.Sprintf(`{"code":200,"data":{"files":[{"key":%q,"fsize":%d,"mimeType":"image/webp"}]}}`, directory+name, len(webp)))
		}
		return reply(miss)
	})
	if got, err := client.FindExported(t.Context(), fingerprint(webp), hash); err != nil || !got.Reused || got.Name != name {
		t.Fatalf("重导 WebP 应复用原对象，得到 %+v, %v", got, err)
	}
	if got, err := client.FindExported(t.Context(), fingerprint([]byte("edited")), hash); err != nil || got.Name != "" {
		t.Fatalf("内容已变更时不能信任 ZIP 中的原图指纹，得到 %+v, %v", got, err)
	}
}
