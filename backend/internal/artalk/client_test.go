package artalk

import "testing"

func TestInvalidAdminConfig(t *testing.T) {
	t.Setenv("ARTALK_ADMIN_NAME", "")
	for _, tc := range []struct{ server, email, password string }{
		{"https://comments.example.org/api", "", ""},
		{"https://comments.example.org", "admin@example.org", ""},
		{"https://comments.example.org", "invalid", "test"},
		{"http://comments.example.org", "admin@example.org", "test"},
	} {
		t.Setenv("ARTALK_SERVER", tc.server)
		t.Setenv("ARTALK_ADMIN_EMAIL", tc.email)
		t.Setenv("ARTALK_ADMIN_PASSWORD", tc.password)
		if client, err := FromEnv(); err == nil || client != nil {
			t.Errorf("不应接受评论配置，地址 %q，邮箱 %q", tc.server, tc.email)
		}
	}
}
