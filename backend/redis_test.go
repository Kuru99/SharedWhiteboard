//go:build api || integration

package main

import (
	"errors"
	"os"
	"testing"

	"github.com/go-redis/redis/v8"
)

// setupTestRedis はグローバルなrdbを差し替えるため、利用するテストは並列実行しない。
func setupTestRedis(t *testing.T) {
	t.Helper()

	addr := os.Getenv("REDIS_TEST_ADDR")
	if addr == "" {
		addr = "localhost:6380"
	}

	if addr != "localhost:6380" {
		t.Fatalf("テストRedisの接続先 %q は許可されていません（localhost:6380 のみ許可）", addr)
	}

	testRDB := redis.NewClient(&redis.Options{Addr: addr, DB: 15})
	if err := testRDB.Ping(ctx).Err(); err != nil {
		_ = testRDB.Close()
		t.Fatalf("テストRedis %s に接続できません: %v\n起動方法: docker compose up -d redis-test", addr, err)
	}
	if err := testRDB.FlushDB(ctx).Err(); err != nil {
		_ = testRDB.Close()
		t.Fatalf("テストRedis %s の初期化に失敗しました: %v\n起動方法: docker compose up -d redis-test", addr, err)
	}

	previousRDB := rdb
	rdb = testRDB
	t.Cleanup(func() {
		rdb = previousRDB
		if err := testRDB.Close(); err != nil && !errors.Is(err, redis.ErrClosed) {
			t.Errorf("テストRedis接続の終了に失敗: %v", err)
		}
	})
}
