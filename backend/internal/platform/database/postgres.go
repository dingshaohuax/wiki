package database

import (
	"errors"
	"os"

	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func OpenPostgres() (*gorm.DB, func() error, error) {
	dsn := os.Getenv("PGSQL_PARAMS")
	if dsn == "" {
		return nil, nil, errors.New("请先配置 PGSQL_PARAMS")
	}
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{
		TranslateError: true,
		Logger:         logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		return nil, nil, errors.New("连接 PostgreSQL 失败，请检查服务、数据库和 PGSQL_PARAMS")
	}
	pool, err := db.DB()
	if err != nil {
		return nil, nil, err
	}
	pool.SetMaxOpenConns(10)
	return db, pool.Close, nil
}
