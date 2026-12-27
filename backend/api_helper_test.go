//go:build api

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-redis/redis/v8"
)

type apiTestResponse struct {
	status int
	header http.Header
	body   []byte
}

func setupAPITest(t *testing.T) *httptest.Server {
	t.Helper()

	previousRDB := rdb
	testRDB := redis.NewClient(&redis.Options{
		Addr: "127.0.0.1:6380",
		DB:   15,
	})
	rdb = testRDB

	if err := testRDB.Ping(ctx).Err(); err != nil {
		_ = testRDB.Close()
		rdb = previousRDB
		t.Fatalf("テスト専用Redis (127.0.0.1:6380 DB 15) に接続できない: %v", err)
	}
	if err := testRDB.FlushDB(ctx).Err(); err != nil {
		_ = testRDB.Close()
		rdb = previousRDB
		t.Fatalf("テスト専用Redisの初期化に失敗: %v", err)
	}

	t.Cleanup(func() {
		if err := testRDB.FlushDB(ctx).Err(); err != nil {
			t.Errorf("テスト専用Redisの後片付けに失敗: %v", err)
		}
		if err := testRDB.Close(); err != nil {
			t.Errorf("テスト専用Redis接続の終了に失敗: %v", err)
		}
		rdb = previousRDB
	})

	mux := http.NewServeMux()
	mux.HandleFunc("/api/boards", corsMiddleware(handleGetBoards))
	mux.HandleFunc("/api/boards/create", corsMiddleware(handleCreateBoard))
	mux.HandleFunc("/api/boards/delete", corsMiddleware(handleDeleteBoard))
	mux.HandleFunc("/api/boards/join", corsMiddleware(handleJoinBoard))
	mux.HandleFunc("/api/boards/info", corsMiddleware(handleBoardInfo))
	mux.HandleFunc("/api/boards/invite/create", corsMiddleware(handleCreateInvite))
	mux.HandleFunc("/api/boards/invite/use", corsMiddleware(handleUseInvite))
	mux.HandleFunc("/api/admin/boards/delete", corsMiddleware(handleAdminDeleteBoard))
	mux.HandleFunc("/api/admin/boards/list", corsMiddleware(handleAdminListBoards))

	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server
}

func requestAPITest(t *testing.T, server *httptest.Server, method, path, body string, headers map[string]string) apiTestResponse {
	t.Helper()

	req, err := http.NewRequest(method, server.URL+path, bytes.NewBufferString(body))
	if err != nil {
		t.Fatalf("HTTPリクエストの作成に失敗: %v", err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}

	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatalf("HTTPリクエストに失敗: %v", err)
	}
	defer resp.Body.Close()

	responseBody, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("HTTPレスポンスの読み込みに失敗: %v", err)
	}
	if got := resp.Header.Get("Access-Control-Allow-Origin"); got != "*" {
		t.Errorf("CORS Allow-Origin = %q, want %q", got, "*")
	}

	return apiTestResponse{
		status: resp.StatusCode,
		header: resp.Header,
		body:   responseBody,
	}
}

func decodeAPITestJSON(t *testing.T, body []byte, value any) {
	t.Helper()
	if err := json.Unmarshal(body, value); err != nil {
		t.Fatalf("レスポンスJSONの解析に失敗: %v; body=%s", err, body)
	}
}

func seedAPITestBoard(t *testing.T, board Board) {
	t.Helper()
	if board.CreatedAt.IsZero() {
		board.CreatedAt = time.Now().UTC()
	}
	if board.UpdatedAt.IsZero() {
		board.UpdatedAt = board.CreatedAt
	}

	data, err := json.Marshal(board)
	if err != nil {
		t.Fatalf("テスト用ボードのJSON化に失敗: %v", err)
	}
	if err := rdb.Set(ctx, fmt.Sprintf(boardMetaKey, board.ID), data, 0).Err(); err != nil {
		t.Fatalf("テスト用ボードの保存に失敗: %v", err)
	}
	if err := rdb.SAdd(ctx, allBoardsKey, board.ID).Err(); err != nil {
		t.Fatalf("全ボード一覧への登録に失敗: %v", err)
	}
	if board.Visibility == VisibilityPublic {
		if err := rdb.SAdd(ctx, boardsIndexKey, board.ID).Err(); err != nil {
			t.Fatalf("公開ボード一覧への登録に失敗: %v", err)
		}
	}
}

func assertAPITestStatus(t *testing.T, response apiTestResponse, want int) {
	t.Helper()
	if response.status != want {
		t.Errorf("ステータス = %d, want %d; body=%s", response.status, want, response.body)
	}
}

func assertAPITestBoardAbsent(t *testing.T, boardID string) {
	t.Helper()
	exists, err := rdb.Exists(ctx, fmt.Sprintf(boardMetaKey, boardID)).Result()
	if err != nil {
		t.Fatalf("ボードデータの確認に失敗: %v", err)
	}
	if exists != 0 {
		t.Errorf("ボード %q のメタデータが残っている", boardID)
	}
}
