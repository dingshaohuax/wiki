package library

import (
	"context"
	"crypto/sha256"
	"fmt"
	"slices"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/auth"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type accountStorage struct {
	Configured     bool                `json:"configured"`
	LimitBytes     int64               `json:"limitBytes"`
	UsedBytes      int64               `json:"usedBytes"`
	CleanupEnabled bool                `json:"cleanupEnabled"`
	CleanupTime    string              `json:"cleanupTime"`
	Scope          string              `json:"scope,omitempty"`
	Candidates     *[]cleanupCandidate `json:"candidates,omitempty" gorm:"-"`
}

// 配额按十进制 MB，站长不限。未单独设置的成员始终跟随当前站点默认值。
func storagePolicy(db *gorm.DB, id int64) (accountStorage, error) {
	var out accountStorage
	err := db.Table("users").Joins("CROSS JOIN site_settings").Where("users.id = ? AND singleton", id).
		Select(`CASE WHEN is_admin THEN 0 ELSE coalesce(storage_limit_mb, default_limit_mb)::bigint * 1000000 END AS limit_bytes,
			asset_cleanup_enabled AS cleanup_enabled`).Take(&out).Error
	return out, err
}

// 同一成员的上传按用户行串行，跨服务实例也不能同时消耗同一份剩余额度。
// NO KEY UPDATE 不阻挡新文档通过外键引用此用户。站长的上传无需查询配额。
func uploadAssetFile(ctx context.Context, db *gorm.DB, storage *dogecloud.Client, name, mediaType, hash string, data []byte) (dogecloud.Asset, error) {
	id := auth.UserID(ctx)
	client := storage.ForUser(id)
	if auth.IsAdmin(ctx) {
		return client.Upload(ctx, name, mediaType, hash, data, 0)
	}
	var asset dogecloud.Asset
	// 等锁、查重、统计时可以取消。PUT 已发出后给云端请求预留超时时间，避免提前释放行锁。
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	lockCtx, finish := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Minute)
	defer finish()
	err := db.WithContext(lockCtx).Transaction(func(tx *gorm.DB) error {
		lock := clause.Locking{Strength: "NO KEY UPDATE", Table: clause.Table{Name: "users"}}
		policy, err := storagePolicy(tx.WithContext(ctx).Clauses(lock), id)
		if err != nil {
			return err
		}
		asset, err = client.Upload(ctx, name, mediaType, hash, data, policy.LimitBytes)
		return err
	})
	return asset, httpError(err)
}

// 仅用于检测预览后切换了账号或存储空间，实际目录始终由会话决定。
func storageScope(storage *dogecloud.Client, id int64) string {
	return fmt.Sprintf("%x", sha256.Sum256(fmt.Appendf(nil, "%s/%d", storage.Bucket(), id)))
}

func readStorage(ctx context.Context, db *gorm.DB, storage *dogecloud.Client, id int64, details bool) (*body[accountStorage], error) {
	db = db.WithContext(ctx)
	info, err := storagePolicy(db, id)
	if err != nil {
		return nil, httpError(err)
	}
	info.Configured = storage != nil
	info.CleanupTime = nextCleanup(time.Now()).Format("15:04")
	if !info.Configured {
		return &body[accountStorage]{info}, nil
	}
	files, err := storage.ForUser(id).ListAssets(ctx)
	if err != nil {
		return nil, httpError(err)
	}
	info.UsedBytes = dogecloud.TotalBytes(files)
	// 用户管理只需要用量，打开个人详情后才检查正文等引用。
	if details {
		unused, err := unusedAssets(db, id, files)
		if err != nil {
			return nil, httpError(err)
		}
		candidates := make([]cleanupCandidate, 0, len(unused))
		for _, file := range unused {
			candidates = append(candidates, cleanupCandidate{file.Name, file.Size, file.ModifiedAt})
		}
		info.Scope = storageScope(storage, id)
		info.Candidates = &candidates
	}
	return &body[accountStorage]{info}, nil
}

func registerStorage(member, admin huma.API, db *gorm.DB, storage *dogecloud.Client) {
	const path = "/api/account/storage"
	huma.Get(member, path, func(ctx context.Context, in *struct {
		Details bool `query:"details"`
	}) (*body[accountStorage], error) {
		return readStorage(ctx, db, storage, auth.UserID(ctx), in.Details)
	})
	huma.Get(admin, "/api/admin/users/{id}/storage", func(ctx context.Context, in *itemID) (*body[accountStorage], error) {
		return readStorage(ctx, db, storage, in.ID, false)
	})

	type defaultLimit struct {
		LimitMB int `json:"limitMB" minimum:"1" maximum:"1000000"`
	}
	huma.Put(admin, "/api/admin/storage-limit", func(ctx context.Context, in *body[defaultLimit]) (*struct{}, error) {
		return nil, affected(db.WithContext(ctx).Exec("UPDATE site_settings SET default_limit_mb = ? WHERE singleton", in.Body.LimitMB))
	})
	type memberLimit struct {
		LimitMB int `json:"limitMB" minimum:"0" maximum:"1000000"`
	}
	huma.Put(admin, "/api/admin/users/{id}/storage-limit", func(ctx context.Context, in *update[memberLimit]) (*struct{}, error) {
		if in.ID == auth.UserID(ctx) {
			return nil, huma.Error403Forbidden("站长存储空间不限额")
		}
		return nil, affected(db.WithContext(ctx).Exec("UPDATE users SET storage_limit_mb = nullif(?, 0) WHERE id = ? AND NOT is_admin",
			in.Body.LimitMB, in.ID))
	})

	type personalSelection struct {
		Scope string   `json:"scope"`
		Names []string `json:"names" nullable:"false" minItems:"1" maxItems:"100"`
	}
	huma.Post(member, path+"/cleanup", func(ctx context.Context, in *body[personalSelection]) (*body[cleanupRun], error) {
		if storage == nil {
			return nil, assetUnavailable()
		}
		id := auth.UserID(ctx)
		if in.Body.Scope != storageScope(storage, id) {
			return nil, huma.Error409Conflict("账号或存储空间已更换，请刷新后重新确认")
		}
		if err := validateSelection(in.Body.Names, false); err != nil {
			return nil, err
		}
		files, err := storage.ForUser(id).ListAssets(ctx)
		if err != nil {
			return nil, httpError(err)
		}
		files = slices.DeleteFunc(files, func(file dogecloud.Asset) bool {
			return !slices.Contains(in.Body.Names, file.Name)
		})
		var run cleanupRun
		lockCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		err = db.WithContext(lockCtx).Transaction(func(tx *gorm.DB) error {
			if err := lockPersonalAssets(tx, id); err != nil {
				return err
			}
			return deleteUnused(ctx, tx, storage, map[int64][]dogecloud.Asset{id: files}, len(in.Body.Names), &run)
		})
		run.At = time.Now()
		return &body[cleanupRun]{run}, httpError(err)
	})
}

// 和全站清理互斥；个人清理只锁定本人的引用来源。锁住 users 主键还会阻止并发新增引用行。
func lockPersonalAssets(tx *gorm.DB, id int64) error {
	if err := tx.Exec("SELECT singleton FROM site_settings WHERE singleton FOR SHARE NOWAIT").Error; err != nil {
		return huma.Error409Conflict("正在清理资源或更新站点设置，请稍后重试")
	}
	for _, query := range []string{
		"SELECT id FROM users WHERE id = ? FOR UPDATE NOWAIT",
		"SELECT id FROM books WHERE user_id = ? FOR SHARE NOWAIT",
		"SELECT id FROM categories WHERE user_id = ? FOR SHARE NOWAIT",
		"SELECT id FROM documents WHERE user_id = ? FOR SHARE NOWAIT",
	} {
		if err := tx.Exec(query, id).Error; err != nil {
			return huma.Error409Conflict("正在保存内容或清理资源，请稍后重试")
		}
	}
	return nil
}
