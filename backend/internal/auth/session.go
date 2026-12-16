package auth

import (
	"cmp"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

type sessionExpiry struct {
	expiresAt     time.Time
	verifiedUntil int64
}

func (a *Auth) openSessions() error {
	addr := strings.TrimSpace(os.Getenv("REDIS_ADDR"))
	if addr == "" {
		a.sessions = make(map[string]sessionExpiry)
		return nil
	}
	db, err := strconv.Atoi(cmp.Or(os.Getenv("REDIS_DB"), "0"))
	if err != nil || db < 0 {
		return errors.New("REDIS_DB 必须是非负整数")
	}
	a.redis = redis.NewClient(&redis.Options{
		Addr: addr, Password: os.Getenv("REDIS_PASSWORD"), DB: db,
		DialTimeout: 3 * time.Second, DialerRetries: 1, MaxRetries: -1,
	})
	if err := a.redis.Ping(context.Background()).Err(); err != nil {
		a.redis.Close()
		return errors.New("连接 Redis 失败，请检查 REDIS_ADDR、REDIS_PASSWORD 和 REDIS_DB")
	}
	return nil
}

func (a *Auth) Close() error {
	if a.redis != nil {
		return a.redis.Close()
	}
	return nil
}

// 密码的随机盐也作为会话版本。换密码会使其他设备的会话失效，首次设密前兼容原有会话。
func (a *Auth) sessionKey(token, salt string) string {
	if salt != "" {
		token = salt + "\x00" + token
	}
	return fmt.Sprintf("wiki:session:%x", sha256.Sum256([]byte(strings.ToLower(a.email)+"\x00"+token)))
}

func (a *Auth) lookupSession(ctx context.Context, token string) (*session, error) {
	salt, err := a.passwordSalt(ctx)
	if err != nil {
		return nil, err
	}
	current := &session{key: a.sessionKey(token, salt), salt: salt}
	if a.redis != nil {
		// 旧会话的值为 1，按已超过邮箱验证时限处理。
		current.verifiedUntil, err = a.redis.Get(ctx, current.key).Int64()
		if errors.Is(err, redis.Nil) {
			return nil, nil
		}
		return current, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	expiry := a.sessions[current.key]
	if !time.Now().Before(expiry.expiresAt) {
		return nil, nil
	}
	current.verifiedUntil = expiry.verifiedUntil
	return current, nil
}

// next 为空时仅注销当前会话。
func (a *Auth) replaceSession(ctx context.Context, next string, verifiedUntil int64) error {
	var previous string
	if current, ok := ctx.Value(sessionKey{}).(*session); ok {
		previous = current.key
	}
	if a.redis != nil {
		pipe := a.redis.TxPipeline()
		if previous != "" {
			pipe.Del(ctx, previous)
		}
		if next != "" {
			pipe.Set(ctx, next, verifiedUntil, sessionTTL)
		}
		_, err := pipe.Exec(ctx)
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	for key, expiry := range a.sessions {
		if key == previous || !now.Before(expiry.expiresAt) {
			delete(a.sessions, key)
		}
	}
	if next != "" {
		a.sessions[next] = sessionExpiry{now.Add(sessionTTL), verifiedUntil}
	}
	return nil
}
