//go:build api

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
)

func TestAPI管理者認証(t *testing.T) {
	tests := []struct {
		name       string
		configured string
		provided   string
		wantStatus int
	}{
		{name: "認証成功", configured: "admin-secret", provided: "admin-secret", wantStatus: http.StatusOK},
		{name: "認証失敗", configured: "admin-secret", provided: "wrong", wantStatus: http.StatusUnauthorized},
		{name: "設定トークンなし", configured: "", provided: "admin-secret", wantStatus: http.StatusUnauthorized},
		{name: "要求トークンなし", configured: "admin-secret", provided: "", wantStatus: http.StatusUnauthorized},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := setupAPITest(t)
			t.Setenv("ADMIN_DELETE_TOKEN", tt.configured)
			headers := map[string]string{}
			if tt.provided != "" {
				headers["X-Admin-Token"] = tt.provided
			}
			response := requestAPITest(t, server, http.MethodPost, "/api/admin/boards/list", "", headers)
			assertAPITestStatus(t, response, tt.wantStatus)
			if tt.wantStatus == http.StatusOK {
				var boards []json.RawMessage
				decodeAPITestJSON(t, response.body, &boards)
				if len(boards) != 0 {
					t.Errorf("初期状態の管理者一覧 = %s, want []", response.body)
				}
				if got := response.header.Get("Cache-Control"); got != "no-store" {
					t.Errorf("Cache-Control = %q, want no-store", got)
				}
			}
		})
	}
}

func TestAPI管理者一覧(t *testing.T) {
	server := setupAPITest(t)
	t.Setenv("ADMIN_DELETE_TOKEN", "admin-secret")
	seedAPITestBoard(t, Board{ID: "admin-public", Title: "公開", Visibility: VisibilityPublic, OwnerID: "owner-a"})
	seedAPITestBoard(t, Board{ID: "admin-private", Title: "非公開", Visibility: VisibilityPrivate, OwnerID: "owner-b"})

	response := requestAPITest(t, server, http.MethodPost, "/api/admin/boards/list", "",
		map[string]string{"X-Admin-Token": "admin-secret"})
	assertAPITestStatus(t, response, http.StatusOK)
	var boards []struct {
		ID         string     `json:"id"`
		Title      string     `json:"title"`
		Visibility Visibility `json:"visibility"`
	}
	decodeAPITestJSON(t, response.body, &boards)
	seen := make(map[string]Visibility)
	for _, board := range boards {
		seen[board.ID] = board.Visibility
	}
	if len(seen) != 2 || seen["admin-public"] != VisibilityPublic || seen["admin-private"] != VisibilityPrivate {
		t.Errorf("管理者一覧に公開・非公開両方が含まれない: %+v", boards)
	}
}

func TestAPI管理者削除(t *testing.T) {
	t.Run("認証済み削除", func(t *testing.T) {
		server := setupAPITest(t)
		t.Setenv("ADMIN_DELETE_TOKEN", "admin-secret")
		board := Board{ID: "admin-delete", Title: "削除対象", Visibility: VisibilityPublic, OwnerID: "owner-a"}
		seedAPITestBoard(t, board)
		if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, board.ID), `{"type":"draw_step"}`).Err(); err != nil {
			t.Fatalf("テスト用状態の保存に失敗: %v", err)
		}
		if err := saveOwnerToken(board.ID, "owner-token"); err != nil {
			t.Fatalf("テスト用作成者トークンの保存に失敗: %v", err)
		}

		response := requestAPITest(t, server, http.MethodPost, "/api/admin/boards/delete",
			fmt.Sprintf(`{"boardId":%q}`, board.ID), map[string]string{"X-Admin-Token": "admin-secret"})
		assertAPITestStatus(t, response, http.StatusOK)
		var result map[string]string
		decodeAPITestJSON(t, response.body, &result)
		if result["status"] != "deleted" {
			t.Errorf("管理者削除レスポンス = %v", result)
		}

		assertAPITestBoardAbsent(t, board.ID)
		for _, key := range []string{
			fmt.Sprintf(boardStateKey, board.ID),
			fmt.Sprintf(ownerTokenKey, board.ID),
		} {
			exists, err := rdb.Exists(ctx, key).Result()
			if err != nil || exists != 0 {
				t.Errorf("削除後のキー %q が残る: exists=%d, err=%v", key, exists, err)
			}
		}
		for _, key := range []string{allBoardsKey, boardsIndexKey} {
			member, err := rdb.SIsMember(ctx, key, board.ID).Result()
			if err != nil || member {
				t.Errorf("削除後に一覧 %q へ残っている: member=%t, err=%v", key, member, err)
			}
		}
		listResponse := requestAPITest(t, server, http.MethodGet, "/api/boards", "", nil)
		var listed []BoardPublic
		decodeAPITestJSON(t, listResponse.body, &listed)
		if len(listed) != 0 {
			t.Errorf("削除後の公開一覧 = %+v, want []", listed)
		}
	})

	t.Run("認証失敗", func(t *testing.T) {
		server := setupAPITest(t)
		t.Setenv("ADMIN_DELETE_TOKEN", "admin-secret")
		seedAPITestBoard(t, Board{ID: "admin-delete-denied", Title: "削除しない", Visibility: VisibilityPrivate, OwnerID: "owner-a"})
		response := requestAPITest(t, server, http.MethodPost, "/api/admin/boards/delete",
			`{"boardId":"admin-delete-denied"}`, map[string]string{"X-Admin-Token": "wrong"})
		assertAPITestStatus(t, response, http.StatusUnauthorized)
		exists, err := rdb.Exists(ctx, fmt.Sprintf(boardMetaKey, "admin-delete-denied")).Result()
		if err != nil || exists != 1 {
			t.Errorf("認証失敗後のボード存在 = %d, want 1, err=%v", exists, err)
		}
	})
}
