package dogecloud

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestListAssets(t *testing.T) {
	client := testClient(t)
	const prefix = hash + "_20261216-000506_"
	const name = prefix + "示例 + #1 (100%).webp"
	const key = directory + name
	const second = prefix + "封面.png"
	uploaded := time.Date(2026, 12, 15, 16, 5, 6, 0, time.UTC)
	modified := uploaded.Add(time.Hour + 100*time.Nanosecond)
	calls := 0
	client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		calls++
		q := req.URL.Query()
		if req.Method != "GET" || req.URL.Path != "/oss/file/list.json" || q.Get("bucket") != "wiki" ||
			q.Get("prefix") != directory || q.Get("limit") != "1000" {
			t.Fatalf("列举范围或请求有误：%s %s", req.Method, req.URL)
		}
		if calls == 1 && !q.Has("continue") {
			return reply(`{"code":200,"data":{"files":[
				{"key":"other/` + name + `","fsize":1},
				{"key":"` + directory + `README","fsize":1},
				{"key":"` + key + `/nested","fsize":1},
				{"key":"` + key + `.folder","fsize":1,"type":"folder"},
				{"key":"` + key + `.disabled","fsize":1,"status":1},
				{"key":"` + key + `.empty","fsize":0},
				{"key":"` + key + `.oversized","fsize":10000001},
				{"key":"` + key + `","fsize":6,"type":"file"}
			],"continue":"` + key + `"}}`)
		}
		if calls != 2 || q.Get("continue") != key {
			t.Fatalf("分页请求有误：%s", req.URL)
		}
		return reply(fmt.Sprintf(`{"code":200,"data":{"files":[
			{"key":%q,"fsize":8,"putTime":%d,"status":0},
			{"key":%q,"fsize":9,"putTime":%d}
		]}}`, directory+second, modified.UnixNano()/100, directory+second+".old", uploaded.Add(-time.Hour).UnixNano()/100))
	})
	got, err := client.ListAssets(t.Context())
	if err != nil || calls != 2 || len(got) != 3 {
		t.Fatalf("文件列表错误：%+v, %v", got, err)
	}
	if got[0].Name != name || got[0].Size != 6 || !got[0].ModifiedAt.Equal(uploaded) ||
		got[1].Name != second || got[1].Size != 8 || !got[1].ModifiedAt.Equal(modified) ||
		!got[2].ModifiedAt.Equal(uploaded) {
		t.Fatalf("未按较晚的时间保留文件：%+v", got)
	}
}

func TestListAssetsFullPage(t *testing.T) {
	client := testClient(t)
	files := make([]string, 1000)
	for i := range files {
		files[i] = fmt.Sprintf(`{"key":"%s%s_20261216-000506_%d.txt","fsize":12}`, directory, hash, i)
	}
	client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		return reply(`{"code":200,"data":{"files":[` + strings.Join(files, ",") + `]}}`)
	})
	if got, err := client.ListAssets(t.Context()); err != nil || len(got) != len(files) {
		t.Fatalf("完整列表遭到截断：%d, %v", len(got), err)
	}
}

func TestListAssetsRejectsPartialResults(t *testing.T) {
	client := testClient(t)
	const key = directory + hash + "_20261216-000506_file"
	const first = `{"code":200,"data":{"files":[{"key":"` + key + `","fsize":6}],"continue":"` + key + `"}}`
	for _, next := range []string{
		`{"code":403,"msg":"secret"}`,
		`{"code":200,"data":{}}`,
		`{"code":200,"data":{"files":[],"continue":"wrong/prefix"}}`,
		`{"code":200,"data":{"files":[],"continue":"` + key + `"}}`,
		`{"code":200,"data":{"files":[{"key":"` + key + `","fsize":6}]}}`,
	} {
		calls := 0
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			calls++
			if calls == 1 {
				return reply(first)
			}
			if calls > 2 {
				t.Fatal("错误的翻页指针未被拒绝")
			}
			return reply(next)
		})
		got, err := client.ListAssets(t.Context())
		if got != nil || err == nil || strings.Contains(err.Error(), "secret") {
			t.Fatalf("部分结果不能参与清理：%+v, %v", got, err)
		}
	}
}

func TestDeleteAssets(t *testing.T) {
	client := testClient(t)
	const prefix = hash + "_20261216-000506_"
	names := []string{prefix + "示例 + #1 (100%).webp", prefix + `"A&B".png`}
	calls := 0
	client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.Method != "POST" || req.URL.String() != "https://api.dogecloud.com/oss/file/delete.json?bucket=wiki" ||
			req.Header.Get("Content-Type") != "application/json" {
			t.Fatalf("删除请求有误：%s %s", req.Method, req.URL)
		}
		body, err := io.ReadAll(req.Body)
		var keys []string
		if err != nil || json.Unmarshal(body, &keys) != nil || !slices.Equal(keys, []string{directory + names[0], directory + names[1]}) {
			t.Fatalf("应只删除指定的 Wiki 文件：%s, %v", body, err)
		}
		mac := hmac.New(sha1.New, []byte("secret"))
		io.WriteString(mac, req.URL.RequestURI()+"\n")
		mac.Write(body)
		if req.Header.Get("Authorization") != "TOKEN access:"+hex.EncodeToString(mac.Sum(nil)) {
			t.Fatal("删除请求应使用实际 JSON 签名")
		}
		return reply(`{"code":200,"msg":"OK"}`)
	})
	if err := client.DeleteAssets(t.Context(), names); err != nil || calls != 1 {
		t.Fatalf("应一次删除两个文件：%v，发起 %d 次请求", err, calls)
	}
	client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		t.Fatal("无效批次不应发起任何删除")
		return nil, nil
	})
	tooMany := make([]string, MaxDeleteBatch+1)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf("%s%d", prefix, i)
	}
	for _, invalid := range [][]string{
		nil, tooMany, {names[0], names[0]}, {names[0], "../other"}, {directory + names[0]}, {prefix + "a/b"},
	} {
		if err := client.DeleteAssets(t.Context(), invalid); err == nil {
			t.Fatal("不应接受无效批次")
		}
	}
	for _, body := range []string{`{"code":403,"msg":"secret"}`, "invalid"} {
		client.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
			return reply(body)
		})
		if err := client.DeleteAssets(t.Context(), names); err == nil || strings.Contains(err.Error(), "secret") {
			t.Fatalf("应拒绝无效响应且不泄漏上游错误：%v", err)
		}
	}
}
