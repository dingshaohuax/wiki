package library

import (
	"context"
	"errors"
	"log"
	"regexp"
	"slices"
	"sync/atomic"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// AssetCleanup 由同一服务的管理接口和定时任务共享。执行结果只保留在内存中。
type AssetCleanup struct {
	db      *gorm.DB
	storage *dogecloud.Client
	last    atomic.Pointer[cleanupRun]
}

type cleanupSettings struct {
	Enabled bool   `json:"enabled" gorm:"column:asset_cleanup_enabled"`
	Bucket  string `json:"bucket,omitempty" gorm:"-"`
	Time    string `json:"time" gorm:"-"`
}

type cleanupRun struct {
	At         time.Time `json:"at"`
	Scheduled  bool      `json:"scheduled"`
	Deleted    int       `json:"deleted"`
	FreedBytes int64     `json:"freedBytes"`
	Skipped    int       `json:"skipped"`
	Failed     int       `json:"failed"`
	Error      string    `json:"error,omitempty"`
}

type cleanupState struct {
	Configured bool            `json:"configured"`
	Settings   cleanupSettings `json:"settings"`
	NextRun    *time.Time      `json:"nextRun,omitempty"`
	LastRun    *cleanupRun     `json:"lastRun,omitempty"`
}

type cleanupSelection struct {
	Bucket string   `json:"bucket"`
	Names  []string `json:"names" nullable:"false" minItems:"1" maxItems:"100"`
}

type cleanupCandidate struct {
	Name       string    `json:"name"`
	Size       int64     `json:"size"`
	UploadedAt time.Time `json:"uploadedAt"`
}

type storageUsage struct {
	UserID int64 `json:"userId"`
	Count  int   `json:"count"`
	Bytes  int64 `json:"bytes"`
}

type cleanupScan struct {
	Bucket     string             `json:"bucket"`
	Total      int                `json:"total"`
	TotalBytes int64              `json:"totalBytes"`
	Used       int                `json:"used"`
	Usage      []storageUsage     `json:"usage" nullable:"false"`
	Candidates []cleanupCandidate `json:"candidates" nullable:"false"`
	unused     map[int64][]dogecloud.Asset
}

var cleanupZone = time.FixedZone("UTC+8", 8*60*60)
var privateCleanupID = regexp.MustCompile(`^private:[A-Za-z0-9_-]{43}$`)

func nextCleanup(now time.Time) time.Time {
	y, m, d := now.In(cleanupZone).Date()
	next := time.Date(y, m, d, 3, 0, 0, 0, cleanupZone)
	if !next.After(now) {
		next = next.AddDate(0, 0, 1)
	}
	return next
}

func (c *AssetCleanup) status(db *gorm.DB) (cleanupState, error) {
	var state cleanupState
	err := db.Table("site_settings").Select("asset_cleanup_enabled").
		Where("singleton").Take(&state.Settings).Error
	if err != nil {
		return state, err
	}
	next := nextCleanup(time.Now())
	state.Settings.Time = next.Format("15:04")
	state.Configured = c.storage != nil
	if c.storage != nil {
		state.Settings.Bucket = c.storage.Bucket()
		if state.Settings.Enabled {
			state.NextRun = &next
		}
	}
	state.LastRun = c.last.Load()
	return state, nil
}

func registerCleanup(admin huma.API, db *gorm.DB, storage *dogecloud.Client) *AssetCleanup {
	const path = "/api/admin/cleanup"
	c := &AssetCleanup{db: db, storage: storage}
	huma.Get(admin, path, func(ctx context.Context, _ *struct{}) (*body[cleanupState], error) {
		state, err := c.status(db.WithContext(ctx))
		return &body[cleanupState]{state}, httpError(err)
	})
	type cleanupSwitch struct {
		Enabled bool   `json:"enabled"`
		Bucket  string `json:"bucket,omitempty"`
	}
	huma.Put(admin, path, func(ctx context.Context, in *body[cleanupSwitch]) (*body[cleanupState], error) {
		if in.Body.Enabled {
			if storage == nil {
				return nil, assetUnavailable()
			}
			if in.Body.Bucket != storage.Bucket() {
				return nil, huma.Error409Conflict("存储空间已更换，请刷新后重新确认计划")
			}
		}
		q := db.WithContext(ctx)
		if err := affected(q.Exec("UPDATE site_settings SET asset_cleanup_enabled = ? WHERE singleton", in.Body.Enabled)); err != nil {
			return nil, err
		}
		state, err := c.status(q)
		return &body[cleanupState]{state}, httpError(err)
	})
	huma.Post(admin, path+"/scan", func(ctx context.Context, _ *struct{}) (*body[cleanupScan], error) {
		if storage == nil {
			return nil, assetUnavailable()
		}
		assets, err := listAssets(ctx, db.WithContext(ctx), storage, nil)
		if err != nil {
			return nil, httpError(err)
		}
		scan, err := scanAssets(db.WithContext(ctx), storage, assets)
		scan.Bucket = storage.Bucket()
		return &body[cleanupScan]{scan}, httpError(err)
	})
	huma.Post(admin, path+"/run", func(ctx context.Context, in *body[cleanupSelection]) (*body[cleanupState], error) {
		if storage == nil {
			return nil, assetUnavailable()
		}
		if in.Body.Bucket != storage.Bucket() {
			return nil, huma.Error409Conflict("存储空间已更换，请刷新后重新扫描")
		}
		if err := validateSelection(in.Body.Names, true); err != nil {
			return nil, err
		}
		state, err := c.run(ctx, &in.Body)
		return &body[cleanupState]{state}, httpError(err)
	})
	return c
}

func validateSelection(names []string, allowPrivateID bool) error {
	seen := make(map[string]bool, len(names))
	for _, name := range names {
		if seen[name] || !(dogecloud.ValidObjectName(name) || allowPrivateID && privateCleanupID.MatchString(name)) {
			return huma.Error422UnprocessableEntity("清理文件名无效或重复")
		}
		seen[name] = true
	}
	return nil
}

// 只用数据库中的用户 ID 构造目录，删除时重新列举，不把请求里的文件名交给存储服务。
func listAssets(ctx context.Context, db *gorm.DB, storage *dogecloud.Client, selection *cleanupSelection) (map[int64][]dogecloud.Asset, error) {
	var users []int64
	if err := db.Table("users").Pluck("id", &users).Error; err != nil {
		return nil, err
	}
	result := make(map[int64][]dogecloud.Asset)
	for _, id := range users {
		client := storage.ForUser(id)
		files, err := client.ListAssets(ctx)
		if err != nil {
			return nil, err
		}
		if selection != nil {
			files = slices.DeleteFunc(files, func(file dogecloud.Asset) bool {
				return !slices.Contains(selection.Names, client.CleanupID(file.Name))
			})
		}
		result[id] = files
	}
	return result, nil
}

// 上传在保存正文或导入 ZIP 之前完成。所有清理入口都保留未满 24 小时的文件。
func unusedAssets(db *gorm.DB, id int64, files []dogecloud.Asset) ([]dogecloud.Asset, error) {
	cutoff := time.Now().Add(-24 * time.Hour)
	used, err := referencedAssets(db, id, files)
	if err != nil {
		return nil, err
	}
	var unused []dogecloud.Asset
	for _, file := range files {
		if !used[file.Name] && !file.ModifiedAt.After(cutoff) {
			unused = append(unused, file)
		}
	}
	return unused, nil
}

func scanAssets(db *gorm.DB, storage *dogecloud.Client, assets map[int64][]dogecloud.Asset) (cleanupScan, error) {
	scan := cleanupScan{Candidates: []cleanupCandidate{}, unused: make(map[int64][]dogecloud.Asset)}
	for id, files := range assets {
		unused, err := unusedAssets(db, id, files)
		if err != nil {
			return cleanupScan{}, err
		}
		client := storage.ForUser(id)
		usage := storageUsage{UserID: id, Count: len(files), Bytes: dogecloud.TotalBytes(files)}
		scan.unused[id] = unused
		scan.Used += len(files) - len(unused)
		for _, file := range unused {
			scan.Candidates = append(scan.Candidates, cleanupCandidate{client.CleanupID(file.Name), file.Size, file.ModifiedAt})
		}
		scan.Total += usage.Count
		scan.TotalBytes += usage.Bytes
		scan.Usage = append(scan.Usage, usage)
	}
	return scan, nil
}

// 手动和定时清理共用站点设置行锁，同时防止清理期间更换站点图片。
func (c *AssetCleanup) run(ctx context.Context, selection *cleanupSelection) (cleanupState, error) {
	var state cleanupState
	var run *cleanupRun
	scheduled := selection == nil
	// 删除已发出后，即使浏览器断线，也要等云端操作结束再释放引用锁。
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	lockCtx, finish := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute+20*time.Second)
	defer finish()
	err := c.db.WithContext(lockCtx).Transaction(func(tx *gorm.DB) error {
		var err error
		lock := clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}
		// 定时任务遇到个人清理时等待其结束，避免错过当天的清理。
		if scheduled {
			lock.Options = ""
		}
		state, err = c.status(tx.Clauses(lock))
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return huma.Error409Conflict("资源清理或站点设置正在更新，请稍后重试")
		}
		if err != nil {
			return err
		}
		if scheduled && !state.Settings.Enabled {
			return nil
		}
		run = &cleanupRun{Scheduled: scheduled}
		return cleanAssets(ctx, tx, c.storage, selection, run)
	})
	if run == nil {
		return state, err
	}
	if err != nil {
		run.Error = httpError(err).Error()
	}
	run.At = time.Now()
	c.last.Store(run)
	state.LastRun = run
	return state, nil
}

func cleanAssets(ctx context.Context, tx *gorm.DB, storage *dogecloud.Client, selection *cleanupSelection, run *cleanupRun) error {
	assets, err := listAssets(ctx, tx, storage, selection)
	if err != nil {
		return err
	}
	// 列举云端文件完成后才锁定引用来源。遇到正在写入的事务直接放弃，读者不受影响。
	if err := tx.Exec("LOCK TABLE books, categories, documents, users IN SHARE MODE NOWAIT").Error; err != nil {
		return huma.Error409Conflict("无法锁定资源引用，可能有内容正在保存，请稍后重试")
	}
	var selected int
	if selection != nil {
		selected = len(selection.Names)
	}
	return deleteUnused(ctx, tx, storage, assets, selected, run)
}

func deleteUnused(ctx context.Context, tx *gorm.DB, storage *dogecloud.Client, assets map[int64][]dogecloud.Asset, selected int, run *cleanupRun) error {
	scan, err := scanAssets(tx, storage, assets)
	if err != nil {
		return err
	}
	if selected > 0 {
		run.Skipped = selected - len(scan.Candidates)
	}
	// 限制云端操作占用写锁的时间。返回异常时无法确认整批结果，停止后续批次。
	if ctx.Err() != nil {
		return huma.Error409Conflict("清理已取消或超时，请重新扫描")
	}
	ctx, cancel := context.WithTimeout(tx.Statement.Context, 12*time.Second)
	defer cancel()
	for id, files := range scan.unused {
		client := storage.ForUser(id)
		for batch := range slices.Chunk(files, dogecloud.MaxDeleteBatch) {
			names := make([]string, len(batch))
			for i, file := range batch {
				names[i] = file.Name
			}
			if err := client.DeleteAssets(ctx, names); err != nil {
				run.Failed = len(batch)
				run.Skipped += len(scan.Candidates) - run.Deleted - run.Failed
				return huma.Error502BadGateway("未能确认多吉云删除结果，请重新扫描后核对")
			}
			run.Deleted += len(batch)
			for _, file := range batch {
				run.FreedBytes += file.Size
			}
		}
	}
	return nil
}

// Schedule 每天北京时间 03:00 读取开关。启动时只安排下一次，不补跑。
func (c *AssetCleanup) Schedule(ctx context.Context) {
	if c.storage == nil {
		return
	}
	for {
		timer := time.NewTimer(time.Until(nextCleanup(time.Now())))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		state, err := c.run(ctx, nil)
		if err != nil {
			log.Printf("定时清理检查失败: %v", err)
		} else if state.Settings.Enabled && state.LastRun != nil {
			log.Printf("定时清理结果: %+v", *state.LastRun)
		}
	}
}
