package validate

import (
	"net/mail"
	"net/url"
	"strings"
)

func Email(s string) bool {
	addr, err := mail.ParseAddress(s)
	return err == nil && addr.Address == s && !strings.ContainsAny(s, "\r\n")
}

// Origin 只接受 HTTP(S) 站点根地址，允许末尾的斜杠。
func Origin(s string) *url.URL {
	u, err := url.Parse(s)
	if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") ||
		u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil
	}
	return u
}
