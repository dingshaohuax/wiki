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

func (a *Auth) openSessions() error {
	addr := strings.TrimSpace(os.Getenv("REDIS_ADDR"))
	if addr == "" {
		a.sessions = make(map[string]time.Time)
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

func (a *Auth) sessionKey(token string) string {
	return fmt.Sprintf("wiki:session:%x", sha256.Sum256([]byte(strings.ToLower(a.email)+"\x00"+token)))
}

func (a *Auth) validSession(ctx context.Context, key string) (bool, error) {
	if a.redis != nil {
		n, err := a.redis.Exists(ctx, key).Result()
		return n == 1, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return time.Now().Before(a.sessions[key]), nil
}

// next 为空时仅注销当前会话。
func (a *Auth) replaceSession(ctx context.Context, next string) error {
	previous, _ := ctx.Value(sessionKey{}).(string)
	if a.redis != nil {
		pipe := a.redis.TxPipeline()
		if previous != "" {
			pipe.Del(ctx, previous)
		}
		if next != "" {
			pipe.Set(ctx, next, "1", sessionTTL)
		}
		_, err := pipe.Exec(ctx)
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	for key, expiry := range a.sessions {
		if key == previous || !now.Before(expiry) {
			delete(a.sessions, key)
		}
	}
	if next != "" {
		a.sessions[next] = now.Add(sessionTTL)
	}
	return nil
}
