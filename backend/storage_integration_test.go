//go:build integration

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestGetBoard(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-get-board"
	got, err := getBoard(boardID)
	if err != nil {
		t.Fatalf("存在しないボードの取得に失敗: %v", err)
	}
	if got != nil {
		t.Fatalf("存在しないボード = %+v, want nil", got)
	}

	want := &Board{
		ID:         boardID,
		Title:      "テストボード",
		Visibility: VisibilityPrivate,
		OwnerID:    "owner-1",
		CreatedAt:  time.Now().UTC(),
		UpdatedAt:  time.Now().UTC(),
	}
	data, err := json.Marshal(want)
	if err != nil {
		t.Fatalf("テスト用ボードのJSON化に失敗: %v", err)
	}
	if err := rdb.Set(ctx, fmt.Sprintf(boardMetaKey, boardID), data, 0).Err(); err != nil {
		t.Fatalf("テスト用ボードの保存に失敗: %v", err)
	}

	got, err = getBoard(boardID)
	if err != nil {
		t.Fatalf("保存したボードの取得に失敗: %v", err)
	}
	if got == nil || *got != *want {
		t.Fatalf("取得したボード = %+v, want %+v", got, want)
	}
}

func TestCreateSession(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-create-session"
		guestID = "guest-1"
	)
	token, err := createSession(boardID, RoleViewer, guestID)
	if err != nil {
		t.Fatalf("セッションの作成に失敗: %v", err)
	}

	data, err := rdb.Get(ctx, fmt.Sprintf(sessionKey, token)).Bytes()
	if err != nil {
		t.Fatalf("Redisからセッションを取得できません: %v", err)
	}
	var got Session
	if err := json.Unmarshal(data, &got); err != nil {
		t.Fatalf("保存されたセッションのJSON解析に失敗: %v", err)
	}
	if got.BoardID != boardID || got.Role != RoleViewer || got.GuestID != guestID || got.CreatedAt.IsZero() {
		t.Errorf("保存されたセッション = %+v, want board=%q role=%q guest=%q", got, boardID, RoleViewer, guestID)
	}
}

func TestResolveRoleWithRedis(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-resolve-role"
	validToken, err := createSession(boardID, RoleViewer, "guest-1")
	if err != nil {
		t.Fatalf("有効なセッションの作成に失敗: %v", err)
	}
	otherBoardToken, err := createSession("another-board", RoleEditor, "guest-2")
	if err != nil {
		t.Fatalf("別ボード用セッションの作成に失敗: %v", err)
	}

	board := &Board{ID: boardID, Visibility: VisibilityPrivate}
	tests := []struct {
		name        string
		accessToken string
		wantRole    Role
		wantOK      bool
	}{
		{name: "有効なセッション", accessToken: validToken, wantRole: RoleViewer, wantOK: true},
		{name: "別ボードのセッション", accessToken: otherBoardToken},
		{name: "存在しないトークン", accessToken: "missing-token"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gotRole, gotOK := resolveRole(boardID, tt.accessToken, board)
			if gotRole != tt.wantRole || gotOK != tt.wantOK {
				t.Errorf("resolveRole() = (%q, %t), want (%q, %t)",
					gotRole, gotOK, tt.wantRole, tt.wantOK)
			}
		})
	}
}

func TestOwnerTokenWithRedis(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-owner-token"
		token   = "owner-secret"
	)
	if err := saveOwnerToken(boardID, token); err != nil {
		t.Fatalf("作成者トークンの保存に失敗: %v", err)
	}

	tests := []struct {
		name  string
		token string
		want  bool
	}{
		{name: "正しいトークン", token: token, want: true},
		{name: "間違ったトークン", token: "wrong-token"},
		{name: "空のトークン"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := verifyOwnerToken(boardID, tt.token); got != tt.want {
				t.Errorf("verifyOwnerToken(%q) = %t, want %t", tt.token, got, tt.want)
			}
		})
	}
}

func TestUpdateBoardStateHistoryOperations(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-history"
	key := fmt.Sprintf(boardStateKey, boardID)
	messages := []string{
		`{"type":"draw_step","id":"shape-a","step":1}`,
		`{"type":"text","id":"text-a","value":"hello"}`,
		`{"type":"draw_step","id":"shape-a","step":2}`,
		`{"type":"draw_step","id":"shape-b","step":1}`,
	}
	for _, message := range messages {
		updateBoardState(boardID, []byte(message))
	}

	got, err := rdb.LRange(ctx, key, 0, -1).Result()
	if err != nil {
		t.Fatalf("描画履歴の取得に失敗: %v", err)
	}
	if !reflect.DeepEqual(got, messages) {
		t.Fatalf("追加後の履歴 = %q, want %q", got, messages)
	}

	updateBoardState(boardID, []byte(`{"type":"undo","id":"shape-a"}`))
	got, err = rdb.LRange(ctx, key, 0, -1).Result()
	if err != nil {
		t.Fatalf("undo後の履歴の取得に失敗: %v", err)
	}
	want := []string{messages[1], messages[3]}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("undo後の履歴 = %q, want %q", got, want)
	}

	updateBoardState(boardID, []byte(`{"type":"clear"}`))
	length, err := rdb.Exists(ctx, key).Result()
	if err != nil {
		t.Fatalf("clear後のキー確認に失敗: %v", err)
	}
	if length != 0 {
		t.Fatalf("clear後に履歴キーが残っている: exists=%d", length)
	}
}

func TestUndoConcurrentWithDrawPreservesUnrelatedMessages(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-undo-concurrent"
	for iteration := 0; iteration < 20; iteration++ {
		if err := rdb.Del(ctx, fmt.Sprintf(boardStateKey, boardID)).Err(); err != nil {
			t.Fatalf("反復 %d の履歴初期化に失敗: %v", iteration, err)
		}
		updateBoardState(boardID, []byte(`{"type":"draw_step","id":"undo-target"}`))

		var wg sync.WaitGroup
		for draw := 0; draw < 8; draw++ {
			wg.Add(1)
			go func(id string) {
				defer wg.Done()
				updateBoardState(boardID, []byte(fmt.Sprintf(`{"type":"draw_step","id":%q}`, id)))
			}(fmt.Sprintf("keep-%d-%d", iteration, draw))
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			updateBoardState(boardID, []byte(`{"type":"undo","id":"undo-target"}`))
		}()
		wg.Wait()

		got, err := rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
		if err != nil {
			t.Fatalf("反復 %d の履歴取得に失敗: %v", iteration, err)
		}
		if len(got) != 8 {
			t.Errorf("反復 %d のundo後履歴件数 = %d, want 8: %q", iteration, len(got), got)
			continue
		}
		seen := make(map[string]bool, len(got))
		for _, message := range got {
			var item struct {
				ID string `json:"id"`
			}
			if err := json.Unmarshal([]byte(message), &item); err != nil {
				t.Errorf("反復 %d の履歴JSONが不正: %q: %v", iteration, message, err)
				continue
			}
			seen[item.ID] = true
		}
		for draw := 0; draw < 8; draw++ {
			id := fmt.Sprintf("keep-%d-%d", iteration, draw)
			if !seen[id] {
				t.Errorf("反復 %d でundo対象外の描画 %q が失われた: %q", iteration, id, got)
			}
		}
		if seen["undo-target"] {
			t.Errorf("反復 %d でundo対象が残った: %q", iteration, got)
		}
	}
}

func TestDeleteBoardRemovesAssociatedRedisData(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-delete-related"
		token   = "storage-session-token"
		invite  = "storage-invite-token"
	)
	board := Board{ID: boardID, Title: "削除対象", Visibility: VisibilityPublic, OwnerID: "owner"}
	boardData, err := json.Marshal(board)
	if err != nil {
		t.Fatalf("ボードJSONの作成に失敗: %v", err)
	}
	if err := rdb.Set(ctx, fmt.Sprintf(boardMetaKey, boardID), boardData, 0).Err(); err != nil {
		t.Fatalf("ボードの保存に失敗: %v", err)
	}
	if err := rdb.SAdd(ctx, allBoardsKey, boardID).Err(); err != nil {
		t.Fatalf("全ボード一覧への登録に失敗: %v", err)
	}
	if err := rdb.SAdd(ctx, boardsIndexKey, boardID).Err(); err != nil {
		t.Fatalf("公開ボード一覧への登録に失敗: %v", err)
	}
	if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, boardID), `{"type":"draw_step","id":"shape"}`).Err(); err != nil {
		t.Fatalf("描画状態の保存に失敗: %v", err)
	}
	if err := saveOwnerToken(boardID, "owner-token"); err != nil {
		t.Fatalf("作成者トークンの保存に失敗: %v", err)
	}
	sessionData, err := json.Marshal(Session{BoardID: boardID, Role: RoleEditor, GuestID: "guest"})
	if err != nil {
		t.Fatalf("セッションJSONの作成に失敗: %v", err)
	}
	if err := rdb.Set(ctx, fmt.Sprintf(sessionKey, token), sessionData, time.Hour).Err(); err != nil {
		t.Fatalf("セッションの保存に失敗: %v", err)
	}
	inviteData, err := json.Marshal(InviteToken{BoardID: boardID, Role: RoleViewer})
	if err != nil {
		t.Fatalf("招待JSONの作成に失敗: %v", err)
	}
	if err := rdb.Set(ctx, fmt.Sprintf(inviteTokenKey, invite), inviteData, 0).Err(); err != nil {
		t.Fatalf("招待の保存に失敗: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/boards/delete",
		strings.NewReader(`{"boardId":"storage-delete-related","owner_token":"owner-token"}`))
	rec := httptest.NewRecorder()
	handleDeleteBoard(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("削除ステータス = %d, want %d: %s", rec.Code, http.StatusOK, rec.Body.String())
	}

	for _, key := range []string{
		fmt.Sprintf(boardMetaKey, boardID),
		fmt.Sprintf(boardStateKey, boardID),
		fmt.Sprintf(ownerTokenKey, boardID),
		fmt.Sprintf(sessionKey, token),
		fmt.Sprintf(inviteTokenKey, invite),
	} {
		exists, err := rdb.Exists(ctx, key).Result()
		if err != nil {
			t.Errorf("削除後のキー %q の確認に失敗: %v", key, err)
		} else if exists != 0 {
			t.Errorf("削除後に関連データ %q が残っている", key)
		}
	}
	for _, key := range []string{allBoardsKey, boardsIndexKey} {
		member, err := rdb.SIsMember(ctx, key, boardID).Result()
		if err != nil || member {
			t.Errorf("削除後にボードが一覧 %q に残る: member=%t, err=%v", key, member, err)
		}
	}
}
