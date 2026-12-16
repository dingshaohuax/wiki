package database

import (
	"errors"
	"os"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const Schema = "wiki"

func OpenPostgres() (*gorm.DB, func() error, error) {
	dsn := os.Getenv("PGSQL_PARAMS")
	if dsn == "" {
		return nil, nil, errors.New("请先配置 PGSQL_PARAMS")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		return nil, nil, errors.New("无法解析 PGSQL_PARAMS")
	}
	// 每条新连接都只在 wiki 中查找业务表，避免误用 public 下的同名表。
	cfg.RuntimeParams["search_path"] = Schema
	pool := stdlib.OpenDB(*cfg)
	pool.SetMaxOpenConns(10)
	db, err := gorm.Open(postgres.New(postgres.Config{Conn: pool}), &gorm.Config{
		TranslateError: true,
		Logger:         logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		pool.Close()
		return nil, nil, errors.New("连接 PostgreSQL 失败，请检查服务、数据库和 PGSQL_PARAMS")
	}
	return db, pool.Close, nil
}
