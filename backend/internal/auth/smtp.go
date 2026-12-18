package auth

import (
	"cmp"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/mail"
	"net/smtp"
	"os"
	"strconv"
	"strings"
	"time"
)

func emailMessage(from, to string, purpose mailPurpose, content string) string {
	subject := mime.BEncoding.Encode("UTF-8", "Wiki "+string(purpose))
	if purpose != reviewMail && purpose != resultMail {
		intro := "登录验证码为"
		if purpose != loginCode {
			intro = "您正在" + strings.TrimSuffix(string(purpose), "验证码") + "，验证码为"
		}
		content = intro + " " + content + "，5 分钟内有效。如非本人操作，请忽略此邮件。"
	}
	return fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n%s\r\n", from, to, subject, content)
}

func smtpSender() (func(string, mailPurpose, string) error, error) {
	host := os.Getenv("EMAIL_SMTP_HOST")
	port := cmp.Or(os.Getenv("EMAIL_SMTP_PORT"), "587")
	user, password := os.Getenv("EMAIL_USER"), os.Getenv("EMAIL_PASS")
	from, err := mail.ParseAddress(cmp.Or(os.Getenv("EMAIL_FROM"), user))
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return nil, errors.New("EMAIL_SMTP_PORT 无效")
	}
	if err != nil || (user == "") != (password == "") {
		return nil, errors.New("请配置 EMAIL_FROM 邮箱，并检查 EMAIL_USER 和 EMAIL_PASS 是否成对设置")
	}
	return func(to string, purpose mailPurpose, content string) error {
		conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, port), 5*time.Second)
		if err != nil {
			return err
		}
		defer conn.Close()
		if err := conn.SetDeadline(time.Now().Add(15 * time.Second)); err != nil {
			return err
		}
		config := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
		if port == "465" {
			conn = tls.Client(conn, config)
		}
		client, err := smtp.NewClient(conn, host)
		if err != nil {
			return err
		}
		if port != "465" {
			if err := client.StartTLS(config); err != nil {
				return err
			}
		}
		if user != "" {
			if err := client.Auth(smtp.PlainAuth("", user, password, host)); err != nil {
				return err
			}
		}
		if err := client.Mail(from.Address); err != nil {
			return err
		}
		if err := client.Rcpt(to); err != nil {
			return err
		}
		data, err := client.Data()
		if err != nil {
			return err
		}
		if _, err := io.WriteString(data, emailMessage(from.String(), to, purpose, content)); err != nil {
			return err
		}
		if err := data.Close(); err != nil {
			return err
		}
		client.Quit()
		return nil
	}, nil
}
