package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
)

func checkImportAssets(t *testing.T, cookie *http.Cookie,
	request func(string, string, string, *http.Cookie, int) *httptest.ResponseRecorder,
	checkHTML func(int64, string)) {
	t.Helper()
	const upload = "documents/import/assets?filename=guide%20%281%29.pdf"
	const data = "%PDF-1.4\n\x00\xff"
	sum := sha256.Sum256([]byte(data))
	lookup := "documents/import/assets?hash=" + base64.RawURLEncoding.EncodeToString(sum[:16])
	request("GET", lookup, "", nil, 401)
	request("POST", upload, data, nil, 401)
	const prefix = "/api/assets/import/"
	name := func(res *httptest.ResponseRecorder) string {
		t.Helper()
		var asset struct{ URL string }
		if json.Unmarshal(res.Body.Bytes(), &asset) != nil || !strings.HasPrefix(asset.URL, prefix) {
			t.Fatalf("预上传未返回导入专用地址：%s", res.Body)
		}
		return strings.TrimPrefix(asset.URL, prefix)
	}
	pdf := name(request("POST", upload, data, cookie, 201))
	if name(request("GET", lookup, "", cookie, 200)) != pdf ||
		name(request("POST", "documents/import/assets?filename=copy.pdf", data, cookie, 201)) != pdf {
		t.Fatal("重复导入文件未复用同一存储对象")
	}
	// 即使是管理员也不能直接访问临时地址。
	for _, session := range []*http.Cookie{nil, cookie} {
		request("GET", prefix+pdf, "", session, 404)
		request("GET", prefix+pdf+"/download", "", session, 404)
	}

	// 复用 checkAssetScopes 上传的图片。附件绑定各自的文档，文档互链指向同批另一篇。
	image := name(request("GET", "documents/import/assets?hash=QxztaRaiohoVbjhwGv5Vuw", "", cookie, 200))
	body := `{"bookId":1,"resolveLinks":true,"documents":[
		{"parentIndex":null,"title":"导入首页","content":"![图](/api/assets/doc-\u00000\u0000/` + image + `) [资料](/api/assets/doc-\u00000\u0000/` + pdf + `) [下页](/article/\u00001\u0000#part)"},
		{"parentIndex":0,"title":"导入子页","content":"[资料](/api/assets/doc-\u00001\u0000/` + pdf + `) [首页](/article/\u00000\u0000)"}
	]}`
	res := request("POST", "documents/import", body, cookie, 201)
	var out struct {
		library.DocumentList
		FirstContent string
	}
	if json.Unmarshal(res.Body.Bytes(), &out) != nil || len(out.Documents) != 2 {
		t.Fatalf("批量导入结果有误：%s", res.Body)
	}
	first, child := out.Documents[0], out.Documents[1]
	if child.ParentID == nil || *child.ParentID != first.ID {
		t.Fatalf("导入后目录关系异常：%s", res.Body)
	}
	firstPath := fmt.Sprintf("/api/assets/doc-%d/", first.ID)
	childPath := fmt.Sprintf("/api/assets/doc-%d/", child.ID)
	next := fmt.Sprintf("/article/%d#part", child.ID)
	back := fmt.Sprintf("/article/%d", first.ID)
	want := "![图](" + firstPath + image + ") [资料](" + firstPath + pdf + ") [下页](" + next + ")"
	if out.FirstContent != want {
		t.Fatalf("首篇返回内容应使用真实的文档编号，得到 %q", out.FirstContent)
	}
	checkHTML(first.ID, `src="`+firstPath+image+`"`)
	checkHTML(first.ID, `href="`+firstPath+pdf+`"`)
	checkHTML(first.ID, `href="`+next+`"`)
	checkHTML(child.ID, `href="`+childPath+pdf+`"`)
	checkHTML(child.ID, `href="`+back+`"`)
	request("GET", firstPath+image, "", nil, 302)
	request("GET", childPath+pdf+"/download", "", nil, 200)
	request("PUT", fmt.Sprintf("documents/%d/permission", child.ID), `{"permission":"hidden"}`, cookie, 200)
	request("GET", childPath+pdf+"/download", "", nil, 404)
	if got := request("GET", firstPath+pdf+"/download", "", nil, 200); got.Body.String() != data {
		t.Fatal("隐藏子文档后首页应仍能下载相同附件")
	}

	// 导出包携带限制标记，原密码不会被复制到新文档。
	res = request("POST", "documents/import", `{"bookId":1,"documents":[
		{"parentIndex":null,"title":"原密码文档","content":"受限资料","hidden":true}
	]}`, cookie, 201)
	if json.Unmarshal(res.Body.Bytes(), &out) != nil || len(out.Documents) != 1 || out.Documents[0].Visible {
		t.Fatalf("受限文档导入后必须保持隐藏：%s", res.Body)
	}
	request("GET", fmt.Sprintf("documents/%d", out.Documents[0].ID), "", nil, 404)

	// 第二篇含非法序号，第一篇也不能写入。普通导入同样不能接受空字符。
	before := request("GET", "books/public?username=owner", "", cookie, 200).Body.String()
	request("POST", "documents/import", strings.Replace(body, `/article/\u00000\u0000`, `/article/\u00002\u0000`, 1), cookie, 422)
	request("POST", "documents/import", strings.Replace(body, `"resolveLinks":true`, `"resolveLinks":false`, 1), cookie, 422)
	if request("GET", "books/public?username=owner", "", cookie, 200).Body.String() != before {
		t.Fatal("无效的批内链接导致部分文档写入")
	}
}
