package main

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/dingshaohuax/wiki/backend/internal/library"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func testPool(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("TEST_PGSQL_PARAMS")
	if dsn == "" {
		t.Skip("未配置 TEST_PGSQL_PARAMS")
	}
	// 两个实例并发写入，不能共用测试事务的单条连接。连接池仅访问随机测试 schema。
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.RuntimeParams["search_path"] = pgx.Identifier{testSchema}.Sanitize()
	pool := stdlib.OpenDB(*cfg)
	t.Cleanup(func() { pool.Close() })
	db, err := gorm.Open(postgres.New(postgres.Config{Conn: pool}), &gorm.Config{TranslateError: true})
	if err != nil {
		t.Fatal(err)
	}
	return db
}

func TestAdminSetup(t *testing.T) {
	db := testPool(t)
	t.Setenv("EMAIL_SMTP_HOST", "")
	t.Setenv("REDIS_ADDR", "")
	t.Setenv("DOGECLOUD_ACCESS_KEY", "")

	t.Run("fresh", func(t *testing.T) {
		checkAdminSetup(t, db, false, "https://wiki.example.com")
	})
	t.Run("demo", func(t *testing.T) {
		checkAdminSetup(t, db, true, "")
	})
}

func checkAdminSetup(t *testing.T, db *gorm.DB, demo bool, origin string) {
	name := pgx.Identifier{testSchema}.Sanitize()
	if err := db.Exec("CREATE SCHEMA " + name).Error; err != nil {
		t.Fatal(err)
	}
	defer db.Exec("DROP SCHEMA " + name + " CASCADE")
	if err := library.Init(db, testSchema); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("UPDATE site_settings SET allow_registration = true, require_approval = false").Error; err != nil {
		t.Fatal(err)
	}
	if demo {
		if err := db.Exec(`INSERT INTO users (id, is_admin, username, email) VALUES (1, true, 'owner', '');
			INSERT INTO books (user_id, path, title) VALUES (1, 'guide', '示例手册')`).Error; err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("WIKI_PUBLIC_URL", origin)
	var logs bytes.Buffer
	defer log.SetOutput(log.Writer())
	log.SetOutput(&logs)
	var handler http.Handler
	request := testRequests(t, &handler)
	checkSession := func(cookie *http.Cookie, setup, login bool) []byte {
		t.Helper()
		state := request("GET", "session", "", cookie, 200).Body.Bytes()
		var status struct{ SetupRequired, LoginEnabled, AllowRegistration bool }
		if err := json.Unmarshal(state, &status); err != nil {
			t.Fatal(err)
		}
		if status.SetupRequired != setup || status.LoginEnabled != login || status.AllowRegistration != login {
			t.Fatalf("初始化、登录或注册状态错误 %+v", status)
		}
		return state
	}
	start := func(setup, login bool) string {
		t.Helper()
		logs.Reset()
		handler, _ = newHandler(db, testAuth(t, db), nil)
		state := checkSession(nil, setup, login)
		if !setup {
			if strings.Contains(logs.String(), "/admin/setup#") {
				t.Fatal("已初始化或只读站点不应生成初始化链接")
			}
			return ""
		}
		link := regexp.MustCompile("站长初始化链接.*"+regexp.QuoteMeta(origin)+`/admin/setup#([a-zA-Z0-9]+)`).FindAllStringSubmatch(logs.String(), -1)
		if len(link) != 1 || bytes.Contains(state, []byte(link[0][1])) {
			t.Fatal("初始化链接应只在启动日志中出现一次")
		}
		return link[0][1]
	}
	const address = `{"email":"first@example.com","token":"ABCDEFGHIJKLMNOPQRSTUVWXYZ"`
	t.Setenv("AUTH_LOG_CODE", "false")
	start(false, false)
	request("POST", "auth/setup/code", address+"}", nil, 403)
	request("POST", "auth/setup", address+`,"username":"editor","code":"000000"}`, nil, 403)

	t.Setenv("AUTH_LOG_CODE", "true")
	type attempt struct {
		handler                        http.Handler
		address, username, email, body string
		res                            *httptest.ResponseRecorder
	}
	prepare := func(username, email string) *attempt {
		t.Helper()
		token := start(true, false)
		addr := `{"email":"` + email + `","token":"` + token + `"`
		request("POST", "auth/setup/code", addr+"}", nil, 204)
		m := regexp.MustCompile(`本地初始化站长验证码 ([0-9]{6})（收件人 ` + regexp.QuoteMeta(email) + `）`).FindStringSubmatch(logs.String())
		if m == nil {
			t.Fatal("未向目标邮箱发送初始化验证码")
		}
		code := m[1]
		request("POST", "auth/login", `{"email":"`+email+`","code":"`+code+`"}`, nil, 401)
		body := func(name, code string) string { return addr + `,"username":"` + name + `","code":"` + code + `"}` }
		// 三项必填。用户名不合法时，修正后可以继续使用已收到的验证码。
		request("POST", "auth/setup", addr+`,"code":"`+code+`"}`, nil, 422)
		request("POST", "auth/setup", addr+`,"username":"`+username+`"}`, nil, 422)
		request("POST", "auth/setup", strings.Replace(body(username, code), `"email":"`+email+`",`, "", 1), nil, 422)
		for _, invalid := range []string{"", "  ", "admin", "a", "BadName", "1st", "end-", strings.Repeat("a", 33)} {
			request("POST", "auth/setup", body(invalid, code), nil, 422)
		}
		wrong := "000000"
		if code == wrong {
			wrong = "000001"
		}
		request("POST", "auth/setup", body(username, wrong), nil, 401)
		request("POST", "auth/setup", strings.Replace(body(username, code), email, "other@example.com", 1), nil, 401)
		return &attempt{handler: handler, address: addr + "}", username: username, email: email, body: body(username, code)}
	}
	first := prepare("editor-1", "first@example.com")
	second := prepare("writer-2", "second@example.com")
	request("POST", "auth/setup/code", first.address, nil, 403)
	request("POST", "auth/setup", first.body, nil, 403)
	request("POST", "auth/apply/code", `{"email":"guest@example.com"}`, nil, 403)
	request("GET", "admin/users", "", nil, 401)

	// 两个实例各有自己的有效链接和验证码。只有一组用户名和邮箱可以成功绑定。
	var wg sync.WaitGroup
	for _, a := range []*attempt{first, second} {
		wg.Go(func() {
			req := httptest.NewRequest("POST", "/api/auth/setup", strings.NewReader(a.body))
			req.Header.Set("Content-Type", "application/json")
			a.res = httptest.NewRecorder()
			a.handler.ServeHTTP(a.res, req)
		})
	}
	wg.Wait()
	if second.res.Code == 204 {
		first, second = second, first
	}
	if first.res.Code != 204 || second.res.Code != 409 || second.res.Header().Get("Set-Cookie") != "" {
		t.Fatalf("并发初始化应只允许一个实例成功，实际为 %d 和 %d", first.res.Code, second.res.Code)
	}
	handler = first.handler
	cookie := sessionCookie(t, first.res)
	state := checkSession(cookie, false, true)
	if !bytes.Contains(state, []byte(`"username":"`+first.username+`"`)) {
		t.Fatal("登录会话未使用初始化时填写的用户名")
	}
	if demo {
		request("GET", "books/guide?username="+first.username, "", cookie, 200)
		request("GET", "library?username=owner", "", nil, 404)
	}
	users := request("GET", "admin/users", "", cookie, 200).Body.String()
	if !strings.Contains(users, first.email) || strings.Contains(users, second.email) {
		t.Fatal("站长邮箱与成功初始化的账号不符")
	}
	request("POST", "auth/setup/code", first.address, nil, 409)
	request("POST", "auth/setup", first.body, nil, 409)
	start(false, true)
	request("POST", "auth/setup", second.body, nil, 409)
	var ok bool
	if err := db.Raw("SELECT EXISTS(SELECT FROM users WHERE id = 1 AND is_admin AND email = ? AND username = ?)", first.email, first.username).Scan(&ok).Error; err != nil || !ok {
		t.Fatalf("初始化或重启后站长信息错误，错误 %v", err)
	}
}
