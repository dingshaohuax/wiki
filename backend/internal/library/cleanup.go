package library

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"slices"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/dingshaohuax/wiki/backend/internal/dogecloud"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type cleanupSettings struct {
	Enabled bool   `json:"enabled" gorm:"-"`
	Bucket  string `json:"bucket,omitempty" gorm:"-"`
	Time    string `json:"time" gorm:"column:run_time" pattern:"^([01][0-9]|2[0-3]):[0-5][0-9]$"`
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
	Configured    bool            `json:"configured" gorm:"-"`
	BucketChanged bool            `json:"bucketChanged,omitempty" gorm:"-"`
	Settings      cleanupSettings `json:"settings" gorm:"embedded"`
	NextRun       *time.Time      `json:"nextRun,omitempty"`
	LastRun       *cleanupRun     `json:"lastRun,omitempty" gorm:"serializer:json"`
	Bucket        string          `json:"-"`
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

type cleanupScan struct {
	Bucket     string             `json:"bucket"`
	Total      int                `json:"total"`
	TotalBytes int64              `json:"totalBytes"`
	Used       int                `json:"used"`
	Candidates []cleanupCandidate `json:"candidates" nullable:"false"`
}

var cleanupZone = time.FixedZone("UTC+8", 8*60*60)

func (s cleanupSettings) next(now time.Time) *time.Time {
	if !s.Enabled {
		return nil
	}
	at, err := time.Parse("15:04", s.Time)
	if err != nil {
		return nil
	}
	y, m, d := now.In(cleanupZone).Date()
	next := time.Date(y, m, d, at.Hour(), at.Minute(), 0, 0, cleanupZone)
	if !next.After(now) {
		next = next.AddDate(0, 0, 1)
	}
	return &next
}

func cleanupConfig(db *gorm.DB, storage *dogecloud.Client) (cleanupState, error) {
	var state cleanupState
	err := db.Table("wiki_asset_cleanup").Take(&state).Error
	state.Configured = storage != nil
	state.Settings.Enabled = state.NextRun != nil
	if storage != nil {
		state.Settings.Bucket = storage.Bucket()
		state.BucketChanged = state.Settings.Enabled && state.Bucket != storage.Bucket()
	}
	return state, err
}

func registerCleanup(admin huma.API, db *gorm.DB, storage *dogecloud.Client) {
	const path = "/api/admin/cleanup"
	huma.Get(admin, path, func(ctx context.Context, _ *struct{}) (*body[cleanupState], error) {
		state, err := cleanupConfig(db.WithContext(ctx), storage)
		return &body[cleanupState]{state}, httpError(err)
	})
	huma.Put(admin, path, func(ctx context.Context, in *body[cleanupSettings]) (*body[cleanupState], error) {
		s := in.Body
		var bucket string
		if s.Enabled {
			if storage == nil {
				return nil, assetUnavailable()
			}
			if s.Bucket != storage.Bucket() {
				return nil, huma.Error409Conflict("存储空间已更换，请刷新后重新确认计划")
			}
			bucket = storage.Bucket()
		}
		q := db.WithContext(ctx)
		err := q.Exec(`UPDATE wiki_asset_cleanup SET run_time = ?, bucket = ?, next_run = ?`,
			s.Time, bucket, s.next(time.Now())).Error
		if err != nil {
			return nil, httpError(err)
		}
		state, err := cleanupConfig(q, storage)
		return &body[cleanupState]{state}, httpError(err)
	})
	huma.Post(admin, path+"/scan", func(ctx context.Context, _ *struct{}) (*body[cleanupScan], error) {
		if storage == nil {
			return nil, assetUnavailable()
		}
		assets, err := storage.ListAssets(ctx)
		if err != nil {
			return nil, httpError(err)
		}
		scan, err := scanAssets(db.WithContext(ctx), assets)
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
		seen := make(map[string]bool)
		for _, name := range in.Body.Names {
			if !dogecloud.ValidObjectName(name) || seen[name] {
				return nil, huma.Error422UnprocessableEntity("清理文件名无效或重复")
			}
			seen[name] = true
		}
		state, err := runCleanup(ctx, db, storage, &in.Body)
		return &body[cleanupState]{state}, httpError(err)
	})
}

func scanAssets(db *gorm.DB, assets []dogecloud.Asset) (cleanupScan, error) {
	scan := cleanupScan{Total: len(assets), Candidates: []cleanupCandidate{}}
	used, err := referencedAssets(db, assets)
	if err != nil {
		return cleanupScan{}, err
	}
	for _, file := range assets {
		scan.TotalBytes += file.Size
		if used[file.Name] {
			scan.Used++
		} else {
			scan.Candidates = append(scan.Candidates, cleanupCandidate{file.Name, file.Size, file.ModifiedAt})
		}
	}
	return scan, nil
}

// 计划和手动清理争用同一行。跨进程仅允许一个执行者，拿到锁后再判断是否到期。
func runCleanup(ctx context.Context, db *gorm.DB, storage *dogecloud.Client, selection *cleanupSelection) (cleanupState, error) {
	var state cleanupState
	scheduled := selection == nil
	// 浏览器在删除请求发出后断线，也要保留数据库锁并记下执行结果。
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	recordCtx, finish := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute+20*time.Second)
	defer finish()
	err := db.WithContext(recordCtx).Transaction(func(tx *gorm.DB) error {
		q := tx.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"})
		if scheduled {
			q = q.Where("next_run <= ?", time.Now())
		}
		var err error
		state, err = cleanupConfig(q, storage)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			if scheduled {
				return nil
			}
			return huma.Error409Conflict("已有清理任务在执行，请稍后重试")
		}
		if err != nil {
			return err
		}
		run := &cleanupRun{Scheduled: scheduled}
		if scheduled && state.BucketChanged {
			run.Error = "存储空间已更换，定时清理已关闭，请核对后重新开启"
			state.Settings.Enabled = false
		} else {
			// 保存点保证查询失败也能记录结果。删除失败时保留此前已成功的批次统计。
			err = tx.Transaction(func(work *gorm.DB) error {
				return cleanAssets(ctx, work, storage, selection, run)
			})
			if err != nil {
				run.Error = httpError(err).Error()
			}
		}
		run.At = time.Now()
		state.LastRun = run
		if scheduled {
			state.NextRun = state.Settings.next(run.At)
		}
		raw, err := json.Marshal(run)
		if err != nil {
			return err
		}
		return tx.Exec("UPDATE wiki_asset_cleanup SET last_run = ?::jsonb, next_run = ?", string(raw), state.NextRun).Error
	})
	return state, err
}

func cleanAssets(ctx context.Context, tx *gorm.DB, storage *dogecloud.Client, selection *cleanupSelection, run *cleanupRun) error {
	assets, err := storage.ListAssets(ctx)
	if err != nil {
		return err
	}
	if selection != nil {
		// 只接受重新从云端列出的选中项，绝不直接将请求中的文件名交给删除接口。
		assets = slices.DeleteFunc(assets, func(asset dogecloud.Asset) bool {
			return !slices.Contains(selection.Names, asset.Name)
		})
	}
	// 列举云端文件完成后才锁定引用来源。遇到正在写入的事务直接放弃，读者不受影响。
	if err := tx.Exec("LOCK TABLE wiki_books, wiki_categories, wiki_documents IN SHARE MODE NOWAIT").Error; err != nil {
		return huma.Error409Conflict("无法锁定资源引用，可能有内容正在保存，请稍后重试")
	}
	scan, err := scanAssets(tx, assets)
	if err != nil {
		return err
	}
	if selection != nil {
		run.Skipped = len(selection.Names) - len(scan.Candidates)
	}
	// 限制云端操作占用写锁的时间。返回异常时无法确认整批结果，停止后续批次。
	if ctx.Err() != nil {
		return huma.Error409Conflict("清理已取消或超时，请重新扫描")
	}
	ctx, cancel := context.WithTimeout(tx.Statement.Context, 12*time.Second)
	defer cancel()
	for batch := range slices.Chunk(scan.Candidates, dogecloud.MaxDeleteBatch) {
		names := make([]string, len(batch))
		for i, file := range batch {
			names[i] = file.Name
		}
		if err := storage.DeleteAssets(ctx, names); err != nil {
			run.Failed = len(batch)
			run.Skipped += len(scan.Candidates) - run.Deleted - run.Failed
			return huma.Error502BadGateway("未能确认多吉云删除结果，请重新扫描后核对")
		}
		run.Deleted += len(batch)
		for _, file := range batch {
			run.FreedBytes += file.Size
		}
	}
	return nil
}

// ScheduleAssetCleanup 只在服务进程启动。错过的计划合并为一次，完成后安排下一次。
func ScheduleAssetCleanup(ctx context.Context, db *gorm.DB) {
	storage := dogecloud.FromEnv()
	if storage == nil {
		return
	}
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		state, err := runCleanup(ctx, db, storage, nil)
		if err != nil {
			log.Printf("定时清理检查失败: %v", err)
		} else if state.LastRun != nil {
			log.Printf("定时清理结果: %+v", *state.LastRun)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
