//go:build integration

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestGetBoard はRedisに保存したボードを正しく取得できることを確認する。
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

// TestCreateSession は発行したセッションの内容がRedisに保存されることを確認する。
func TestCreateSession(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-create-session"
		guestID = "guest-1"
	)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPrivate})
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

// TestResolveRoleWithRedis は有効・別ボード・未登録のセッションで権限を正しく解決することを確認する。
func TestResolveRoleWithRedis(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-resolve-role"
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPrivate})
	seedWebSocketBoard(t, Board{ID: "another-board", Visibility: VisibilityPrivate})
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

// TestOwnerTokenWithRedis は所有者トークンの保存内容を照合し、誤ったトークンを拒否することを確認する。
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

// TestUpdateBoardStateHistoryOperations はGuestID単位のLIFO履歴とclear世代更新を確認する。
func TestUpdateBoardStateHistoryOperations(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-history"
		guestID = "storage-history-guest"
	)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
	key := fmt.Sprintf(boardStateKey, boardID)
	messages := []string{
		`{"type":"draw_step","id":"shape-a","undoId":"operation-a","step":1}`,
		`{"type":"text","id":"text-a","undoId":"operation-text","value":"hello"}`,
		`{"type":"draw_step","id":"shape-a","undoId":"operation-a","step":2}`,
		`{"type":"draw_step","id":"shape-b","undoId":"operation-b","step":1}`,
	}
	for _, message := range messages {
		_, _ = updateBoardState(boardID, guestID, []byte(message))
	}

	got, err := rdb.LRange(ctx, key, 0, -1).Result()
	if err != nil {
		t.Fatalf("描画履歴の取得に失敗: %v", err)
	}
	if len(got) != len(messages) {
		t.Fatalf("追加後の状態件数 = %d, want %d: %q", len(got), len(messages), got)
	}
	for i, message := range got {
		var state struct {
			ID        string `json:"id"`
			UndoOwner string `json:"undoOwner"`
		}
		if err := json.Unmarshal([]byte(message), &state); err != nil {
			t.Fatalf("追加後の状態JSON解析に失敗: %q: %v", message, err)
		}
		var original struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal([]byte(messages[i]), &original); err != nil {
			t.Fatalf("テストメッセージJSON解析に失敗: %v", err)
		}
		if state.ID != original.ID || state.UndoOwner != guestID {
			t.Fatalf("保存状態 = %+v, want id=%q owner=%q", state, original.ID, guestID)
		}
	}

	if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo","id":"client-forged-id"}`)); !updated || id != "shape-b" {
		t.Fatalf("最初のUndo = (%t, %q), want (true, shape-b)", updated, id)
	}
	got, err = rdb.LRange(ctx, key, 0, -1).Result()
	if err != nil {
		t.Fatalf("undo後の履歴の取得に失敗: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("最初のUndo後の状態件数 = %d, want 3", len(got))
	}
	for _, message := range got {
		var state struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal([]byte(message), &state); err != nil {
			t.Fatalf("Undo後の状態JSON解析に失敗: %v", err)
		}
		if state.ID == "shape-b" {
			t.Fatalf("最新描画がUndo後も残っている: %q", message)
		}
	}
	if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); !updated || id != "text-a" {
		t.Fatalf("2回目のUndo = (%t, %q), want (true, text-a)", updated, id)
	}
	if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); !updated || id != "shape-a" {
		t.Fatalf("3回目のUndo = (%t, %q), want (true, shape-a)", updated, id)
	}
	if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); updated || id != "" {
		t.Fatalf("空履歴のUndo = (%t, %q), want (false, empty)", updated, id)
	}

	if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"text","id":"before-clear"}`)); !updated {
		t.Fatal("clear前のテキスト追加に失敗")
	}
	if updated, _ := updateBoardState(boardID, "other-guest", []byte(`{"type":"text","id":"other-before-clear"}`)); !updated {
		t.Fatal("別GuestIDのclear前テキスト追加に失敗")
	}
	if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"clear"}`)); !updated {
		t.Fatal("clearに失敗")
	}
	length, err := rdb.Exists(ctx, key).Result()
	if err != nil {
		t.Fatalf("clear後のキー確認に失敗: %v", err)
	}
	if length != 0 {
		t.Fatalf("clear後に履歴キーが残っている: exists=%d", length)
	}
	generation, err := rdb.Get(ctx, fmt.Sprintf(boardUndoGenerationKey, boardID)).Int64()
	if err != nil || generation != 1 {
		t.Fatalf("clear後のUndo世代 = %d, want 1, err=%v", generation, err)
	}
	if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); updated || id != "" {
		t.Fatalf("clear後の古いUndo = (%t, %q), want (false, empty)", updated, id)
	}
	if updated, id := updateBoardState(boardID, "other-guest", []byte(`{"type":"undo"}`)); updated || id != "" {
		t.Fatalf("clear後の別GuestIDの古いUndo = (%t, %q), want (false, empty)", updated, id)
	}
	newGenerationHistory := fmt.Sprintf(boardUndoHistoryKey, boardID, "1")
	if exists, err := rdb.Exists(ctx, newGenerationHistory).Result(); err != nil || exists != 0 {
		t.Fatalf("clear後に新世代Undo履歴が作成された: exists=%d err=%v", exists, err)
	}
}

// TestCreateSessionRejectsEmptyGuestID は所有者を特定できないSessionの発行を拒否する。
func TestCreateSessionRejectsEmptyGuestID(t *testing.T) {
	setupTestRedis(t)
	for _, guestID := range []string{"", " \t"} {
		if token, err := createSession("storage-empty-guest", RoleEditor, guestID); err == nil || token != "" {
			t.Fatalf("GuestID %qでSessionが発行された: token=%q err=%v", guestID, token, err)
		}
	}
}

// TestUndoHistoryLimitAndOwnerIsolation は履歴上限と衝突IDの所有者分離を確認する。
func TestUndoHistoryLimitAndOwnerIsolation(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-undo-limit"
		guestA  = "guest-a"
		guestB  = "guest-b"
	)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})

	for i := 0; i < 55; i++ {
		id := fmt.Sprintf("text-%d", i)
		if updated, _ := updateBoardState(boardID, guestA, []byte(fmt.Sprintf(`{"type":"text","id":%q}`, id))); !updated {
			t.Fatalf("テキスト%dの追加に失敗", i)
		}
	}
	historyKey := fmt.Sprintf(boardUndoHistoryKey, boardID, "0")
	historyJSON, err := rdb.HGet(ctx, historyKey, guestA).Result()
	if err != nil {
		t.Fatalf("Undo履歴の取得に失敗: %v", err)
	}
	var history []struct {
		ID     string `json:"id"`
		UndoID string `json:"undoId"`
	}
	if err := json.Unmarshal([]byte(historyJSON), &history); err != nil {
		t.Fatalf("Undo履歴のJSON解析に失敗: %v", err)
	}
	if len(history) != 50 {
		t.Fatalf("50件にtrimされた履歴 = %d件, want 50", len(history))
	}
	if history[0].ID != "text-5" || history[49].ID != "text-54" ||
		history[0].UndoID != "text-5" || history[49].UndoID != "text-54" {
		t.Fatalf("50件にtrimされた履歴の範囲 = 先頭%+v 末尾%+v", history[0], history[len(history)-1])
	}
	for i := 0; i < 50; i++ {
		updated, id := updateBoardState(boardID, guestA, []byte(`{"type":"undo"}`))
		want := fmt.Sprintf("text-%d", 54-i)
		if !updated || id != want {
			t.Fatalf("Undo%d = (%t, %q), want (true, %q)", i, updated, id, want)
		}
	}
	states, err := rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
	if err != nil {
		t.Fatalf("状態取得に失敗: %v", err)
	}
	if len(states) != 5 {
		t.Fatalf("上限超過後にUndoできない古い状態件数 = %d, want 5", len(states))
	}

	if updated, _ := updateBoardState(boardID, guestA, []byte(`{"type":"draw_step","id":"collision","x0":0,"y0":0,"x1":1,"y1":1}`)); !updated {
		t.Fatal("Guest Aの描画追加に失敗")
	}
	if updated, _ := updateBoardState(boardID, guestB, []byte(`{"type":"draw_step","id":"collision","x0":2,"y0":2,"x1":3,"y1":3}`)); !updated {
		t.Fatal("Guest Bの描画追加に失敗")
	}
	if updated, id := updateBoardState(boardID, guestA, []byte(`{"type":"undo","id":"collision"}`)); !updated || id != "collision" {
		t.Fatalf("衝突IDのGuest A Undo = (%t, %q)", updated, id)
	}
	states, err = rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
	if err != nil {
		t.Fatalf("衝突後の状態取得に失敗: %v", err)
	}
	if len(states) != 6 {
		t.Fatalf("Guest AのUndoでGuest Bの衝突IDも削除された: 残数=%d, want 6", len(states))
	}
	for _, message := range states {
		var state struct {
			ID        string `json:"id"`
			UndoOwner string `json:"undoOwner"`
		}
		if err := json.Unmarshal([]byte(message), &state); err != nil {
			t.Fatalf("状態JSON解析に失敗: %v", err)
		}
		if state.ID == "collision" && state.UndoOwner != guestB {
			t.Fatalf("衝突後に残った操作の所有者 = %q, want %q", state.UndoOwner, guestB)
		}
	}
	if updated, id := updateBoardState(boardID, guestB, []byte(`{"type":"undo"}`)); !updated || id != "collision" {
		t.Fatalf("Guest BのUndo = (%t, %q)", updated, id)
	}
}

// TestUndoSeparatesVisualIDsFromOperations は同じ表示IDを使う別操作と、複数stepのストロークを区別する。
func TestUndoSeparatesVisualIDsFromOperations(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-undo-operation-ids"
		guestID = "guest-a"
	)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
	for _, message := range []string{
		`{"type":"draw_step","id":"same-visible-id","undoId":"stroke-one","x0":0,"y0":0,"x1":1,"y1":1}`,
		`{"type":"draw_step","id":"same-visible-id","undoId":"stroke-one","x0":1,"y0":1,"x1":2,"y1":2}`,
		`{"type":"draw_step","id":"same-visible-id","undoId":"stroke-two","x0":3,"y0":3,"x1":4,"y1":4}`,
	} {
		if updated, _ := updateBoardState(boardID, guestID, []byte(message)); !updated {
			t.Fatalf("描画追加に失敗: %s", message)
		}
	}

	if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); !updated || id != "same-visible-id" {
		t.Fatalf("2つ目のストロークUndo = (%t, %q)", updated, id)
	}
	stateKey := fmt.Sprintf(boardStateKey, boardID)
	states, err := rdb.LRange(ctx, stateKey, 0, -1).Result()
	if err != nil {
		t.Fatalf("Undo後の状態取得に失敗: %v", err)
	}
	if len(states) != 2 {
		t.Fatalf("1回のUndoで消えたstep数が不正: 残数=%d, want 2", len(states))
	}
	for _, message := range states {
		var state struct {
			UndoID string `json:"undoId"`
		}
		if err := json.Unmarshal([]byte(message), &state); err != nil {
			t.Fatalf("状態JSON解析に失敗: %v", err)
		}
		if state.UndoID != "stroke-one" {
			t.Fatalf("別ストロークが残った: undoId=%q", state.UndoID)
		}
	}
	if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); !updated {
		t.Fatal("複数stepストロークのUndoに失敗")
	}
	if length, err := rdb.LLen(ctx, stateKey).Result(); err != nil || length != 0 {
		t.Fatalf("複数stepストロークのUndo後の状態数=%d, err=%v; want 0", length, err)
	}

	for _, message := range []string{
		`{"type":"draw_step","id":"collision-old","undoId":"shared-operation","x0":0,"y0":0,"x1":1,"y1":1}`,
		`{"type":"draw_step","id":"collision-new","undoId":"shared-operation","x0":2,"y0":2,"x1":3,"y1":3}`,
	} {
		if updated, _ := updateBoardState(boardID, guestID, []byte(message)); !updated {
			t.Fatalf("undoId衝突の描画追加に失敗: %s", message)
		}
	}
	if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); !updated || id != "collision-new" {
		t.Fatalf("undoId衝突時の最新操作Undo = (%t, %q), want (true, collision-new)", updated, id)
	}
	states, err = rdb.LRange(ctx, stateKey, 0, -1).Result()
	if err != nil || len(states) != 1 {
		t.Fatalf("undoId衝突のUndo後状態 = %q, err=%v; want 1件", states, err)
	}
	var remaining struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(states[0]), &remaining); err != nil || remaining.ID != "collision-old" {
		t.Fatalf("undoId衝突で別操作が残っていない: remaining=%+v, err=%v", remaining, err)
	}
	if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); !updated || id != "collision-old" {
		t.Fatalf("undoId衝突後の次操作Undo = (%t, %q), want (true, collision-old)", updated, id)
	}
}

// TestUndoMigratesLegacyHistory は旧List形式の履歴を維持したままUndoできることを確認する。
func TestUndoMigratesLegacyHistory(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-undo-legacy"
		guestID = "guest-legacy"
	)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
	legacyHistoryKey := fmt.Sprintf(boardUndoLegacyHistoryKey, boardID, "0", guestID)
	if err := rdb.RPush(ctx, legacyHistoryKey, "legacy-text").Err(); err != nil {
		t.Fatalf("旧Undo履歴作成に失敗: %v", err)
	}
	if err := rdb.SAdd(ctx, fmt.Sprintf(boardUndoIndexKey, boardID), legacyHistoryKey).Err(); err != nil {
		t.Fatalf("旧Undo履歴キーの登録に失敗: %v", err)
	}
	if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, boardID),
		`{"type":"text","id":"legacy-text","undoOwner":"guest-legacy"}`).Err(); err != nil {
		t.Fatalf("旧ボード状態作成に失敗: %v", err)
	}

	if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); !updated || id != "legacy-text" {
		t.Fatalf("旧形式履歴のUndo = (%t, %q), want (true, legacy-text)", updated, id)
	}
	if exists, err := rdb.Exists(ctx, legacyHistoryKey).Result(); err != nil || exists != 0 {
		t.Fatalf("移行後も旧Undo履歴が残っている: exists=%d, err=%v", exists, err)
	}
	if length, err := rdb.LLen(ctx, fmt.Sprintf(boardStateKey, boardID)).Result(); err != nil || length != 0 {
		t.Fatalf("旧履歴のUndo後のボード状態数=%d, err=%v; want 0", length, err)
	}
}

// TestUndoMixedLegacyAndNewHistory は旧形式文字列と新形式オブジェクトが混在する履歴の移行・Undo・stale除去を確認する。
func TestUndoMixedLegacyAndNewHistory(t *testing.T) {
	setupTestRedis(t)

	t.Run("混在履歴の移行とUndoが正しい", func(t *testing.T) {
		const (
			boardID = "storage-undo-mixed-legacy"
			guestID = "guest-mixed"
		)
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
		stateKey := fmt.Sprintf(boardStateKey, boardID)
		historyKey := fmt.Sprintf(boardUndoHistoryKey, boardID, "0")

		if err := rdb.RPush(ctx, stateKey,
			`{"type":"text","id":"legacy-first","undoOwner":"guest-mixed"}`,
			`{"type":"draw_step","id":"new-op","undoId":"new-op-id","undoOwner":"guest-mixed"}`,
		).Err(); err != nil {
			t.Fatalf("混在テストのボード状態作成に失敗: %v", err)
		}
		if err := rdb.HSet(ctx, historyKey, guestID,
			`["legacy-first","stale-legacy",{"id":"new-op","undoId":"new-op-id"}]`,
		).Err(); err != nil {
			t.Fatalf("混在テストのUndo履歴作成に失敗: %v", err)
		}

		// 描画追加時に旧形式文字列は新形式へ移行され、staleな旧形式文字列は除去される。
		if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"text","id":"added-after-mix","undoId":"added-op"}`)); !updated {
			t.Fatal("混在履歴での新規テキスト追加に失敗")
		}
		rawHistory, err := rdb.HGet(ctx, historyKey, guestID).Result()
		if err != nil {
			t.Fatalf("移行後Undo履歴の取得に失敗: %v", err)
		}
		var migrated []struct {
			ID     string `json:"id"`
			UndoID string `json:"undoId"`
		}
		if err := json.Unmarshal([]byte(rawHistory), &migrated); err != nil {
			t.Fatalf("移行後Undo履歴が新形式オブジェクト配列ではない: raw=%q err=%v", rawHistory, err)
		}
		if len(migrated) != 3 ||
			migrated[0].ID != "legacy-first" || migrated[0].UndoID != "legacy-first" ||
			migrated[1].ID != "new-op" || migrated[1].UndoID != "new-op-id" ||
			migrated[2].ID != "added-after-mix" || migrated[2].UndoID != "added-op" {
			t.Fatalf("移行後Undo履歴の内容が不正: %+v", migrated)
		}

		// LIFO順で全3操作をUndoできることを確認する。
		for _, wantID := range []string{"added-after-mix", "new-op", "legacy-first"} {
			updated, gotID := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`))
			if !updated || gotID != wantID {
				t.Fatalf("混在履歴Undo = (%t, %q), want (true, %q)", updated, gotID, wantID)
			}
		}
		if length, err := rdb.LLen(ctx, stateKey).Result(); err != nil || length != 0 {
			t.Fatalf("全Undo後のボード状態数=%d, err=%v; want 0", length, err)
		}
	})

	t.Run("staleな旧形式List履歴のみの場合に安全に処理する", func(t *testing.T) {
		const (
			boardID = "storage-undo-stale-legacy-list"
			guestID = "guest-stale-legacy"
		)
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
		legacyHistoryKey := fmt.Sprintf(boardUndoLegacyHistoryKey, boardID, "0", guestID)
		historyKey := fmt.Sprintf(boardUndoHistoryKey, boardID, "0")
		if err := rdb.RPush(ctx, legacyHistoryKey, "missing-legacy-op").Err(); err != nil {
			t.Fatalf("stale旧形式履歴作成に失敗: %v", err)
		}
		if err := rdb.SAdd(ctx, fmt.Sprintf(boardUndoIndexKey, boardID), legacyHistoryKey).Err(); err != nil {
			t.Fatalf("stale旧形式履歴キー登録に失敗: %v", err)
		}

		if updated, id := updateBoardState(boardID, guestID, []byte(`{"type":"undo"}`)); updated || id != "" {
			t.Fatalf("stale旧形式履歴のUndo = (%t, %q), want (false, empty)", updated, id)
		}
		if exists, err := rdb.Exists(ctx, legacyHistoryKey).Result(); err != nil || exists != 0 {
			t.Fatalf("stale旧形式履歴キーが残っている: exists=%d, err=%v", exists, err)
		}
		if exists, err := rdb.HExists(ctx, historyKey, guestID).Result(); err != nil || exists {
			t.Fatalf("stale旧形式履歴のHashフィールドが残っている: exists=%t, err=%v", exists, err)
		}
	})
}

// TestUndoWithLargeBoardHistoryPreservesOrderAndLimit は大量描画履歴下でもUndoが正しく対象操作のみ削除し、他操作の順序と上限50件を維持することを確認する。
func TestUndoWithLargeBoardHistoryPreservesOrderAndLimit(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID     = "storage-undo-large-history"
		guestTarget = "guest-large-target"
		guestOther  = "guest-large-other"
		otherCount  = 2500
	)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
	stateKey := fmt.Sprintf(boardStateKey, boardID)

	expectedOther := make([]string, 0, otherCount)
	for i := 0; i < otherCount; i++ {
		msg := fmt.Sprintf(`{"type":"draw_step","id":"other-%d","undoId":"other-%d","undoOwner":%q}`, i, i, guestOther)
		expectedOther = append(expectedOther, msg)
	}
	const chunkSize = 250
	for start := 0; start < len(expectedOther); start += chunkSize {
		end := start + chunkSize
		if end > len(expectedOther) {
			end = len(expectedOther)
		}
		values := make([]interface{}, 0, end-start)
		for _, msg := range expectedOther[start:end] {
			values = append(values, msg)
		}
		if err := rdb.RPush(ctx, stateKey, values...).Err(); err != nil {
			t.Fatalf("大量テスト履歴の投入に失敗: %v", err)
		}
	}

	// 上限50件を超える操作を追加し、最後に複数stepストロークを追加する。
	for i := 0; i < 55; i++ {
		msg := fmt.Sprintf(`{"type":"text","id":"target-%d","undoId":"target-%d"}`, i, i)
		if updated, _ := updateBoardState(boardID, guestTarget, []byte(msg)); !updated {
			t.Fatalf("対象Guestの操作%d追加に失敗", i)
		}
	}
	for step := 1; step <= 3; step++ {
		msg := fmt.Sprintf(`{"type":"draw_step","id":"multi-step","undoId":"multi-op","step":%d}`, step)
		if updated, _ := updateBoardState(boardID, guestTarget, []byte(msg)); !updated {
			t.Fatalf("複数stepストロークstep=%dの追加に失敗", step)
		}
	}

	historyKey := fmt.Sprintf(boardUndoHistoryKey, boardID, "0")
	historyJSON, err := rdb.HGet(ctx, historyKey, guestTarget).Result()
	if err != nil {
		t.Fatalf("大量履歴下のUndo履歴取得に失敗: %v", err)
	}
	var history []struct {
		ID     string `json:"id"`
		UndoID string `json:"undoId"`
	}
	if err := json.Unmarshal([]byte(historyJSON), &history); err != nil {
		t.Fatalf("Undo履歴JSON解析に失敗: %v", err)
	}
	if len(history) != 50 {
		t.Fatalf("大量履歴下のUndo履歴件数 = %d, want 50", len(history))
	}

	// 複数stepストロークが1回のUndoで全step削除されることを確認する。
	if updated, id := updateBoardState(boardID, guestTarget, []byte(`{"type":"undo"}`)); !updated || id != "multi-step" {
		t.Fatalf("大量履歴下の複数step Undo = (%t, %q), want (true, multi-step)", updated, id)
	}
	states, err := rdb.LRange(ctx, stateKey, 0, -1).Result()
	if err != nil {
		t.Fatalf("Undo後の大量履歴取得に失敗: %v", err)
	}
	if len(states) != otherCount+55 {
		t.Fatalf("Undo後の履歴件数 = %d, want %d", len(states), otherCount+55)
	}
	for i := 0; i < otherCount; i++ {
		if states[i] != expectedOther[i] {
			t.Fatalf("他Guestの履歴 index=%d が変化した: got=%s want=%s", i, states[i], expectedOther[i])
		}
	}
}

// TestUndoSkipsStaleHistoryEntries は存在しない操作履歴を飛ばし、他ユーザーの履歴を維持する。
func TestUndoSkipsStaleHistoryEntries(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-undo-stale"
		guestA  = "guest-a"
		guestB  = "guest-b"
	)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
	if updated, _ := updateBoardState(boardID, guestA, []byte(`{"type":"text","id":"text-a","undoId":"operation-a"}`)); !updated {
		t.Fatal("Guest Aのテキスト追加に失敗")
	}
	if updated, _ := updateBoardState(boardID, guestB, []byte(`{"type":"text","id":"text-b","undoId":"operation-b"}`)); !updated {
		t.Fatal("Guest Bのテキスト追加に失敗")
	}

	historyKey := fmt.Sprintf(boardUndoHistoryKey, boardID, "0")
	if err := rdb.HSet(ctx, historyKey, guestA, `["operation-a","stale-operation"]`).Err(); err != nil {
		t.Fatalf("Guest Aの古いUndo履歴設定に失敗: %v", err)
	}
	updated, id := updateBoardState(boardID, guestA, []byte(`{"type":"undo"}`))
	if !updated || id != "text-a" {
		t.Fatalf("古い履歴を飛ばしたUndo = (%t, %q), want (true, text-a)", updated, id)
	}

	if err := rdb.HSet(ctx, historyKey, guestA, `["stale-one","stale-two","stale-three"]`).Err(); err != nil {
		t.Fatalf("存在しない履歴設定に失敗: %v", err)
	}
	if updated, id := updateBoardState(boardID, guestA, []byte(`{"type":"undo"}`)); updated || id != "" {
		t.Fatalf("有効履歴なしのUndo = (%t, %q), want (false, empty)", updated, id)
	}
	if exists, err := rdb.HExists(ctx, historyKey, guestA).Result(); err != nil || exists {
		t.Fatalf("stale履歴が除去されていない: exists=%t, err=%v", exists, err)
	}
	historyJSON, err := rdb.HGet(ctx, historyKey, guestB).Result()
	var guestBHistory []struct {
		ID     string `json:"id"`
		UndoID string `json:"undoId"`
	}
	if err != nil || json.Unmarshal([]byte(historyJSON), &guestBHistory) != nil ||
		len(guestBHistory) != 1 || guestBHistory[0].ID != "text-b" || guestBHistory[0].UndoID != "operation-b" {
		t.Fatalf("Guest Bの履歴に影響した: history=%q, err=%v", historyJSON, err)
	}
	states, err := rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
	if err != nil || len(states) != 1 {
		t.Fatalf("Guest AのUndoでGuest Bの状態が変化した: states=%q, err=%v", states, err)
	}
}

// TestClearExpiresPreviousUndoGenerations はclearで旧世代だけにTTLを設定し、世代ごとに期限を更新する。
func TestClearExpiresPreviousUndoGenerations(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-undo-generation-ttl"
		guestID = "guest-ttl"
	)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
	stateKey := fmt.Sprintf(boardStateKey, boardID)
	historyKey0 := fmt.Sprintf(boardUndoHistoryKey, boardID, "0")
	historyKey1 := fmt.Sprintf(boardUndoHistoryKey, boardID, "1")
	historyKey2 := fmt.Sprintf(boardUndoHistoryKey, boardID, "2")

	if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"text","id":"before-clear"}`)); !updated {
		t.Fatal("clear前のテキスト追加に失敗")
	}
	legacyHistoryKey := fmt.Sprintf(boardUndoLegacyHistoryKey, boardID, "previous-generation", "legacy-guest")
	if err := rdb.RPush(ctx, legacyHistoryKey, "legacy-text").Err(); err != nil {
		t.Fatalf("旧形式履歴作成に失敗: %v", err)
	}
	if err := rdb.SAdd(ctx, fmt.Sprintf(boardUndoIndexKey, boardID), legacyHistoryKey).Err(); err != nil {
		t.Fatalf("旧形式履歴キーの登録に失敗: %v", err)
	}
	if ttl, err := rdb.TTL(ctx, historyKey0).Result(); err != nil || ttl != -1 {
		t.Fatalf("現世代履歴にclear前TTLがある: ttl=%v, err=%v", ttl, err)
	}
	if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"clear"}`)); !updated {
		t.Fatal("1回目のclearに失敗")
	}
	oldTTL0, err := rdb.TTL(ctx, historyKey0).Result()
	if err != nil || oldTTL0 < boardUndoHistoryTTL-time.Minute || oldTTL0 > boardUndoHistoryTTL {
		t.Fatalf("clear後の旧世代TTL=%v, err=%v", oldTTL0, err)
	}
	legacyTTL, err := rdb.TTL(ctx, legacyHistoryKey).Result()
	if err != nil || legacyTTL < boardUndoHistoryTTL-time.Minute || legacyTTL > boardUndoHistoryTTL {
		t.Fatalf("clear後の旧List形式履歴TTL=%v, err=%v", legacyTTL, err)
	}
	if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"text","id":"between-clears"}`)); !updated {
		t.Fatal("1回目clear後のテキスト追加に失敗")
	}
	if ttl, err := rdb.TTL(ctx, historyKey1).Result(); err != nil || ttl != -1 {
		t.Fatalf("新世代履歴にTTLがある: ttl=%v, err=%v", ttl, err)
	}
	if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"clear"}`)); !updated {
		t.Fatal("2回目のclearに失敗")
	}
	oldTTL0AfterSecondClear, err := rdb.TTL(ctx, historyKey0).Result()
	if err != nil || oldTTL0AfterSecondClear > oldTTL0 {
		t.Fatalf("2回目clearで第0世代TTLが延長された: first=%v second=%v err=%v", oldTTL0, oldTTL0AfterSecondClear, err)
	}
	oldTTL1, err := rdb.TTL(ctx, historyKey1).Result()
	if err != nil || oldTTL1 < boardUndoHistoryTTL-time.Minute || oldTTL1 > boardUndoHistoryTTL {
		t.Fatalf("2回目clear後の第1世代TTL=%v, err=%v", oldTTL1, err)
	}
	if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"text","id":"after-second-clear"}`)); !updated {
		t.Fatal("2回目clear後のテキスト追加に失敗")
	}
	if ttl, err := rdb.TTL(ctx, historyKey2).Result(); err != nil || ttl != -1 {
		t.Fatalf("2回clear後の現世代履歴にTTLがある: ttl=%v, err=%v", ttl, err)
	}
	if length, err := rdb.Exists(ctx, stateKey).Result(); err != nil || length != 1 {
		t.Fatalf("現世代の描画状態が不正: exists=%d, err=%v", length, err)
	}

	undoIndexKey := fmt.Sprintf(boardUndoIndexKey, boardID)
	indexedKeys, err := rdb.SMembers(ctx, undoIndexKey).Result()
	if err != nil || len(indexedKeys) != 4 {
		t.Fatalf("複数clear後のUndoインデックス = %q, err=%v; want 4 keys", indexedKeys, err)
	}
	if err := rdb.PExpire(ctx, historyKey0, time.Millisecond).Err(); err != nil {
		t.Fatalf("旧Undo履歴の期限設定に失敗: %v", err)
	}
	time.Sleep(10 * time.Millisecond)
	if updated, _ := updateBoardState(boardID, guestID, []byte(`{"type":"clear"}`)); !updated {
		t.Fatal("期限切れインデックス整理用のclearに失敗")
	}
	indexedKeys, err = rdb.SMembers(ctx, undoIndexKey).Result()
	if err != nil || len(indexedKeys) != 3 {
		t.Fatalf("期限切れキー整理後のUndoインデックス = %q, err=%v; want 3 keys", indexedKeys, err)
	}
	for _, key := range indexedKeys {
		if key == historyKey0 {
			t.Fatalf("期限切れUndo履歴のインデックスが残っている: %q", key)
		}
	}
}

// TestUndoConcurrentUpdatesAreAtomic は同時描画とUndoでGuestID別履歴が混ざらないことを確認する。
func TestUndoConcurrentUpdatesAreAtomic(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-undo-concurrent"
		count   = 8
	)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
	for iteration := 0; iteration < 50; iteration++ {
		_, _ = updateBoardState(boardID, "clearer", []byte(`{"type":"clear"}`))
		var wg sync.WaitGroup
		for _, guestID := range []string{"guest-a", "guest-b"} {
			for i := 0; i < count; i++ {
				wg.Add(1)
				go func(guest string, index int) {
					defer wg.Done()
					message := []byte(fmt.Sprintf(`{"type":"text","id":"text-%d"}`, index))
					if updated, _ := updateBoardState(boardID, guest, message); !updated {
						t.Errorf("Guest %s の同時描画が失敗", guest)
					}
				}(guestID, i)
			}
		}
		wg.Wait()

		for _, guestID := range []string{"guest-a", "guest-b"} {
			for i := 0; i < count; i++ {
				wg.Add(1)
				go func(guest string) {
					defer wg.Done()
					if updated, _ := updateBoardState(boardID, guest, []byte(`{"type":"undo","id":"forged"}`)); !updated {
						t.Errorf("Guest %s の同時Undoが失敗", guest)
					}
				}(guestID)
			}
		}
		wg.Wait()

		states, err := rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
		if err != nil {
			t.Fatalf("反復%dの状態取得に失敗: %v", iteration, err)
		}
		if len(states) != 0 {
			t.Fatalf("反復%dで同時Undo後に状態が残った: %q", iteration, states)
		}
	}

	_, _ = updateBoardState(boardID, "guest-a", []byte(`{"type":"text","id":"clear-race"}`))
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = updateBoardState(boardID, "guest-a", []byte(`{"type":"undo"}`))
	}()
	go func() {
		defer wg.Done()
		_, _ = updateBoardState(boardID, "guest-b", []byte(`{"type":"clear"}`))
	}()
	wg.Wait()
	states, err := rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
	if err != nil {
		t.Fatalf("clearとUndo競合後の状態取得に失敗: %v", err)
	}
	if len(states) != 0 {
		t.Fatalf("clearとUndo競合後に状態が残った: %q", states)
	}
}

// TestDeleteBoardRemovesAssociatedRedisData はボード削除後に関連キーと一覧登録が残らないことを確認する。
func TestDeleteBoardRemovesAssociatedRedisData(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-delete-related"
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
	if updated, _ := updateBoardState(boardID, "undo-guest", []byte(`{"type":"text","id":"undo-text"}`)); !updated {
		t.Fatal("Undo履歴のテストデータ作成に失敗")
	}
	if err := saveOwnerToken(boardID, "owner-token"); err != nil {
		t.Fatalf("作成者トークンの保存に失敗: %v", err)
	}
	sessionTokens := make([]string, 0, 2)
	firstSessionToken, err := createSession(boardID, RoleEditor, "guest-1")
	if err != nil {
		t.Fatalf("1つ目のセッション作成に失敗: %v", err)
	}
	sessionTokens = append(sessionTokens, firstSessionToken)
	sessionsKey := fmt.Sprintf(boardSessionsKey, boardID)
	if err := rdb.PExpire(ctx, sessionsKey, time.Second).Err(); err != nil {
		t.Fatalf("更新確認用のセッション一覧有効期限設定に失敗: %v", err)
	}
	secondSessionToken, err := createSession(boardID, RoleEditor, "guest-2")
	if err != nil {
		t.Fatalf("2つ目のセッション作成に失敗: %v", err)
	}
	sessionTokens = append(sessionTokens, secondSessionToken)
	indexTTLAfter, err := rdb.PTTL(ctx, sessionsKey).Result()
	if err != nil {
		t.Fatalf("更新後のセッション一覧有効期限取得に失敗: %v", err)
	}
	if indexTTLAfter < 29*24*time.Hour {
		t.Fatalf("2つ目の追加でセッション一覧の有効期限が更新されない: after=%v", indexTTLAfter)
	}
	for _, token := range sessionTokens {
		member, err := rdb.SIsMember(ctx, sessionsKey, token).Result()
		if err != nil || !member {
			t.Fatalf("セッション一覧にトークン %q がない: member=%t, err=%v", token, member, err)
		}
		if exists, err := rdb.Exists(ctx, fmt.Sprintf(sessionKey, token)).Result(); err != nil || exists != 1 {
			t.Fatalf("セッションキー %q が存在しない: exists=%d, err=%v", token, exists, err)
		}
	}
	sessionTTL, err := rdb.PTTL(ctx, fmt.Sprintf(sessionKey, secondSessionToken)).Result()
	if err != nil {
		t.Fatalf("セッション有効期限の取得に失敗: %v", err)
	}
	indexTTL, err := rdb.PTTL(ctx, sessionsKey).Result()
	if err != nil {
		t.Fatalf("セッション一覧有効期限の取得に失敗: %v", err)
	}
	if difference := indexTTL - sessionTTL; difference < -time.Second || difference > time.Second {
		t.Fatalf("セッションと一覧の有効期限が異なる: session=%v, index=%v", sessionTTL, indexTTL)
	}

	inviteRequest := httptest.NewRequest(http.MethodPost, "/api/boards/invite/create",
		strings.NewReader(fmt.Sprintf(`{"board_id":%q,"role":"viewer","access_token":%q}`, boardID, firstSessionToken)))
	inviteRecorder := httptest.NewRecorder()
	handleCreateInvite(inviteRecorder, inviteRequest)
	if inviteRecorder.Code != http.StatusOK {
		t.Fatalf("招待作成ステータス = %d, want %d: %s", inviteRecorder.Code, http.StatusOK, inviteRecorder.Body.String())
	}
	var inviteResponse struct {
		InviteToken string `json:"invite_token"`
	}
	if err := json.Unmarshal(inviteRecorder.Body.Bytes(), &inviteResponse); err != nil {
		t.Fatalf("招待作成レスポンスの解析に失敗: %v", err)
	}
	invite := inviteResponse.InviteToken
	invitesKey := fmt.Sprintf(boardInvitesKey, boardID)
	inviteMember, err := rdb.SIsMember(ctx, invitesKey, invite).Result()
	if err != nil || !inviteMember {
		t.Fatalf("招待一覧にトークン %q がない: member=%t, err=%v", invite, inviteMember, err)
	}
	inviteIndexTTL, err := rdb.TTL(ctx, invitesKey).Result()
	if err != nil || inviteIndexTTL != -1 {
		t.Fatalf("招待一覧に期限が設定されている: ttl=%v, err=%v", inviteIndexTTL, err)
	}
	undoHistoryKey := fmt.Sprintf(boardUndoHistoryKey, boardID, "0")
	if updated, _ := updateBoardState(boardID, "clear-guest", []byte(`{"type":"clear"}`)); !updated {
		t.Fatal("Undo履歴世代更新のテストデータ作成に失敗")
	}
	if updated, _ := updateBoardState(boardID, "undo-guest", []byte(`{"type":"text","id":"undo-text-after-clear"}`)); !updated {
		t.Fatal("新世代Undo履歴のテストデータ作成に失敗")
	}
	nextGenerationUndoHistoryKey := fmt.Sprintf(boardUndoHistoryKey, boardID, "1")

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
		fmt.Sprintf(boardUndoGenerationKey, boardID),
		fmt.Sprintf(boardUndoIndexKey, boardID),
		fmt.Sprintf(boardUndoLegacyCleanupKey, boardID),
		undoHistoryKey,
		nextGenerationUndoHistoryKey,
		fmt.Sprintf(ownerTokenKey, boardID),
		sessionsKey,
		invitesKey,
		fmt.Sprintf(sessionKey, firstSessionToken),
		fmt.Sprintf(sessionKey, secondSessionToken),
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

// TestDeleteBoardRejectsUntrackedLegacyTokens は集合未登録の旧セッション・招待が残っていても、削除後の接続と招待使用が404になることを確認する。
func TestDeleteBoardRejectsUntrackedLegacyTokens(t *testing.T) {
	const (
		boardID     = "storage-delete-untracked-tokens"
		ownerToken  = "storage-untracked-owner"
		session     = "storage-untracked-session"
		inviteToken = "storage-untracked-invite"
	)
	server := setupWebSocketIntegration(t)
	seedWebSocketBoard(t, Board{ID: boardID, Title: "旧トークン", Visibility: VisibilityPrivate})
	if err := saveOwnerToken(boardID, ownerToken); err != nil {
		t.Fatalf("作成者トークンの保存に失敗: %v", err)
	}

	sessionData, err := json.Marshal(Session{
		BoardID: boardID, Role: RoleEditor, GuestID: "legacy-guest", CreatedAt: time.Now(),
	})
	if err != nil {
		t.Fatalf("旧セッションJSONの作成に失敗: %v", err)
	}
	if err := rdb.Set(ctx, fmt.Sprintf(sessionKey, session), sessionData, time.Hour).Err(); err != nil {
		t.Fatalf("集合未登録セッションの保存に失敗: %v", err)
	}
	inviteData, err := json.Marshal(InviteToken{
		BoardID: boardID, Role: RoleViewer, CreatedAt: time.Now(),
	})
	if err != nil {
		t.Fatalf("旧招待JSONの作成に失敗: %v", err)
	}
	if err := rdb.Set(ctx, fmt.Sprintf(inviteTokenKey, inviteToken), inviteData, 0).Err(); err != nil {
		t.Fatalf("集合未登録招待の保存に失敗: %v", err)
	}
	for _, indexKey := range []string{
		fmt.Sprintf(boardSessionsKey, boardID),
		fmt.Sprintf(boardInvitesKey, boardID),
	} {
		for _, token := range []string{session, inviteToken} {
			member, err := rdb.SIsMember(ctx, indexKey, token).Result()
			if err != nil || member {
				t.Fatalf("旧トークンが記録用集合 %q に登録されている: token=%q, member=%t, err=%v", indexKey, token, member, err)
			}
		}
	}

	deleteRequest := httptest.NewRequest(http.MethodPost, "/api/boards/delete",
		strings.NewReader(fmt.Sprintf(`{"boardId":%q,"owner_token":%q}`, boardID, ownerToken)))
	deleteRecorder := httptest.NewRecorder()
	handleDeleteBoard(deleteRecorder, deleteRequest)
	if deleteRecorder.Code != http.StatusOK {
		t.Fatalf("ボード削除ステータス = %d, want %d: %s", deleteRecorder.Code, http.StatusOK, deleteRecorder.Body.String())
	}

	conn, response, err := dialWebSocketTest(t, server, boardID, session)
	if conn != nil {
		_ = conn.Close()
	}
	if err == nil {
		t.Fatal("削除済みボードへの旧セッション接続が成功した")
	}
	if response == nil {
		t.Fatalf("旧セッション接続のHTTP応答がない: %v", err)
	}
	if response.StatusCode != http.StatusNotFound {
		t.Errorf("削除済みボードへのWebSocketステータス = %d, want %d", response.StatusCode, http.StatusNotFound)
	}
	_ = response.Body.Close()
	assertWebSocketBoardNotStored(t, boardID)

	inviteRequest := httptest.NewRequest(http.MethodPost, "/api/boards/invite/use",
		strings.NewReader(fmt.Sprintf(`{"invite_token":%q,"guest_id":"legacy-guest"}`, inviteToken)))
	inviteRecorder := httptest.NewRecorder()
	handleUseInvite(inviteRecorder, inviteRequest)
	if inviteRecorder.Code != http.StatusNotFound {
		t.Errorf("削除済みボードへの旧招待利用ステータス = %d, want %d: %s",
			inviteRecorder.Code, http.StatusNotFound, inviteRecorder.Body.String())
	}
}

// TestCreateBoardAtomicity はPublic/Privateボード作成の原子性、型不一致時の不完全データ抑止、乱数失敗時のRedis不変性を確認する。
func TestCreateBoardAtomicity(t *testing.T) {
	t.Run("Publicボード作成が正常に完了する", func(t *testing.T) {
		setupTestRedis(t)
		req := httptest.NewRequest(http.MethodPost, "/api/boards/create",
			strings.NewReader(`{"title":"公開作成テスト","visibility":"public","owner_id":"owner-pub"}`))
		rec := httptest.NewRecorder()
		handleCreateBoard(rec, req)
		if rec.Code != http.StatusCreated {
			t.Fatalf("Public作成ステータス = %d, want %d: %s", rec.Code, http.StatusCreated, rec.Body.String())
		}
		var resp struct {
			Board       Board  `json:"board"`
			AccessToken string `json:"access_token"`
			OwnerToken  string `json:"owner_token"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("レスポンス解析に失敗: %v", err)
		}
		if resp.Board.ID == "" || resp.OwnerToken == "" || resp.AccessToken != "" {
			t.Fatalf("Public作成レスポンスが不正: %+v", resp)
		}
		for _, indexKey := range []string{allBoardsKey, boardsIndexKey} {
			if ok, err := rdb.SIsMember(ctx, indexKey, resp.Board.ID).Result(); err != nil || !ok {
				t.Fatalf("インデックス %q に登録されていない: ok=%t err=%v", indexKey, ok, err)
			}
		}
	})

	t.Run("Privateボード作成でOwnerSessionと30日TTLが原子的に保存される", func(t *testing.T) {
		setupTestRedis(t)
		req := httptest.NewRequest(http.MethodPost, "/api/boards/create",
			strings.NewReader(`{"title":"非公開作成テスト","visibility":"private","owner_id":"owner-priv"}`))
		rec := httptest.NewRecorder()
		handleCreateBoard(rec, req)
		if rec.Code != http.StatusCreated {
			t.Fatalf("Private作成ステータス = %d, want %d: %s", rec.Code, http.StatusCreated, rec.Body.String())
		}
		var resp struct {
			Board       Board  `json:"board"`
			AccessToken string `json:"access_token"`
			OwnerToken  string `json:"owner_token"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("レスポンス解析に失敗: %v", err)
		}
		if resp.Board.ID == "" || resp.OwnerToken == "" || resp.AccessToken == "" {
			t.Fatalf("Private作成レスポンスが不正: %+v", resp)
		}
		if ok, err := rdb.SIsMember(ctx, allBoardsKey, resp.Board.ID).Result(); err != nil || !ok {
			t.Fatalf("allBoardsKeyに登録されていない: ok=%t err=%v", ok, err)
		}
		if ok, err := rdb.SIsMember(ctx, boardsIndexKey, resp.Board.ID).Result(); err != nil || ok {
			t.Fatalf("PrivateボードがboardsIndexKeyに登録された: ok=%t err=%v", ok, err)
		}
		sessTTL, err := rdb.TTL(ctx, fmt.Sprintf(sessionKey, resp.AccessToken)).Result()
		if err != nil || sessTTL <= 29*24*time.Hour {
			t.Fatalf("OwnerSession TTL = %v, err=%v", sessTTL, err)
		}
		sessionsTTL, err := rdb.TTL(ctx, fmt.Sprintf(boardSessionsKey, resp.Board.ID)).Result()
		if err != nil || sessionsTTL <= 29*24*time.Hour {
			t.Fatalf("boardSessionsKey TTL = %v, err=%v", sessionsTTL, err)
		}
	})

	t.Run("Redisキー型不一致時は500を返し部分データが残らない", func(t *testing.T) {
		setupTestRedis(t)
		// allBoardsKeyをSetではなくStringにして型不一致を発生させる。
		if err := rdb.Set(ctx, allBoardsKey, "wrong-type", 0).Err(); err != nil {
			t.Fatalf("型不一致データ作成に失敗: %v", err)
		}
		before, err := rdb.DBSize(ctx).Result()
		if err != nil {
			t.Fatalf("作成前DBSize取得に失敗: %v", err)
		}

		req := httptest.NewRequest(http.MethodPost, "/api/boards/create",
			strings.NewReader(`{"title":"型不一致テスト","visibility":"private","owner_id":"owner-err"}`))
		rec := httptest.NewRecorder()
		handleCreateBoard(rec, req)
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("型不一致時のステータス = %d, want %d: %s", rec.Code, http.StatusInternalServerError, rec.Body.String())
		}

		after, err := rdb.DBSize(ctx).Result()
		if err != nil {
			t.Fatalf("作成後DBSize取得に失敗: %v", err)
		}
		if after != before {
			t.Fatalf("型不一致失敗時に部分キーが作成された: before=%d after=%d", before, after)
		}
	})

	t.Run("トークン生成失敗時は500を返しRedisを変更しない", func(t *testing.T) {
		setupTestRedis(t)
		prev := randRead
		randRead = func([]byte) (int, error) { return 0, errors.New("rand error") }
		t.Cleanup(func() { randRead = prev })

		before, err := rdb.DBSize(ctx).Result()
		if err != nil {
			t.Fatalf("作成前DBSize取得に失敗: %v", err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/boards/create",
			strings.NewReader(`{"title":"乱数失敗テスト","visibility":"public","owner_id":"owner-rand"}`))
		rec := httptest.NewRecorder()
		handleCreateBoard(rec, req)
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("乱数失敗時のステータス = %d, want %d: %s", rec.Code, http.StatusInternalServerError, rec.Body.String())
		}
		after, err := rdb.DBSize(ctx).Result()
		if err != nil {
			t.Fatalf("作成後DBSize取得に失敗: %v", err)
		}
		if after != before {
			t.Fatalf("乱数失敗時にRedisが変更された: before=%d after=%d", before, after)
		}
	})
}

// TestCreateSessionAndInviteAtomicity はSession・Invite作成の正常系・Board不存在・型不一致・トークン衝突・削除競合・TTL維持を確認する。
func TestCreateSessionAndInviteAtomicity(t *testing.T) {
	t.Run("正常作成とTTL仕様", func(t *testing.T) {
		setupTestRedis(t)
		const boardID = "storage-atomic-sess-invite"
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPrivate})

		sessToken, err := createSession(boardID, RoleEditor, "guest-1")
		if err != nil {
			t.Fatalf("createSessionに失敗: %v", err)
		}
		sessTTL, err := rdb.TTL(ctx, fmt.Sprintf(sessionKey, sessToken)).Result()
		if err != nil || sessTTL <= 29*24*time.Hour {
			t.Fatalf("Session TTL = %v, err=%v", sessTTL, err)
		}
		sessionsTTL, err := rdb.TTL(ctx, fmt.Sprintf(boardSessionsKey, boardID)).Result()
		if err != nil || sessionsTTL <= 29*24*time.Hour {
			t.Fatalf("boardSessionsKey TTL = %v, err=%v", sessionsTTL, err)
		}

		inviteTok, err := createInvite(boardID, RoleViewer)
		if err != nil {
			t.Fatalf("createInviteに失敗: %v", err)
		}
		if ttl, err := rdb.TTL(ctx, fmt.Sprintf(inviteTokenKey, inviteTok)).Result(); err != nil || ttl != -1 {
			t.Fatalf("Invite TTL = %v, want -1 (永続), err=%v", ttl, err)
		}
		if ttl, err := rdb.TTL(ctx, fmt.Sprintf(boardInvitesKey, boardID)).Result(); err != nil || ttl != -1 {
			t.Fatalf("boardInvitesKey TTL = %v, want -1 (永続), err=%v", ttl, err)
		}
	})

	t.Run("Board不存在時はerrBoardNotFoundを返す", func(t *testing.T) {
		setupTestRedis(t)
		if _, err := createSession("missing-board", RoleEditor, "guest-1"); !errors.Is(err, errBoardNotFound) {
			t.Fatalf("createSession(missing) err = %v, want %v", err, errBoardNotFound)
		}
		if _, err := createInvite("missing-board", RoleViewer); !errors.Is(err, errBoardNotFound) {
			t.Fatalf("createInvite(missing) err = %v, want %v", err, errBoardNotFound)
		}
	})

	t.Run("Redisキー型不一致時はエラーとなりトークンキーを作成しない", func(t *testing.T) {
		setupTestRedis(t)
		const boardID = "storage-atomic-type-mismatch"
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPrivate})
		if err := rdb.Set(ctx, fmt.Sprintf(boardSessionsKey, boardID), "wrong-type", 0).Err(); err != nil {
			t.Fatalf("Session一覧の型不一致作成に失敗: %v", err)
		}
		if err := rdb.Set(ctx, fmt.Sprintf(boardInvitesKey, boardID), "wrong-type", 0).Err(); err != nil {
			t.Fatalf("Invite一覧の型不一致作成に失敗: %v", err)
		}
		before, err := rdb.DBSize(ctx).Result()
		if err != nil {
			t.Fatalf("DBSize取得に失敗: %v", err)
		}

		if _, err := createSession(boardID, RoleEditor, "guest-1"); err == nil {
			t.Fatal("Session一覧の型不一致でcreateSessionが成功した")
		}
		if _, err := createInvite(boardID, RoleViewer); err == nil {
			t.Fatal("Invite一覧の型不一致でcreateInviteが成功した")
		}
		after, err := rdb.DBSize(ctx).Result()
		if err != nil || after != before {
			t.Fatalf("型不一致時にキー数が変化した: before=%d after=%d err=%v", before, after, err)
		}
	})

	t.Run("トークン衝突時はerrTokenConflictを返し既存キーを上書きしない", func(t *testing.T) {
		setupTestRedis(t)
		const boardID = "storage-atomic-token-conflict"
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPrivate})

		prev := randRead
		randRead = func(b []byte) (int, error) {
			for i := range b {
				b[i] = 0xab
			}
			return len(b), nil
		}
		t.Cleanup(func() { randRead = prev })

		if _, err := createSession(boardID, RoleEditor, "first-guest"); err != nil {
			t.Fatalf("1回目createSessionに失敗: %v", err)
		}
		if _, err := createSession(boardID, RoleViewer, "second-guest"); !errors.Is(err, errTokenConflict) {
			t.Fatalf("衝突createSession err = %v, want %v", err, errTokenConflict)
		}

		if _, err := createInvite(boardID, RoleEditor); err != nil {
			t.Fatalf("1回目createInviteに失敗: %v", err)
		}
		if _, err := createInvite(boardID, RoleViewer); !errors.Is(err, errTokenConflict) {
			t.Fatalf("衝突createInvite err = %v, want %v", err, errTokenConflict)
		}
	})

	t.Run("Board削除との競合でも不整合が起きない", func(t *testing.T) {
		setupTestRedis(t)
		const (
			boardID    = "storage-session-delete-race"
			ownerToken = "race-owner-token"
		)
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPrivate})
		if err := saveOwnerToken(boardID, ownerToken); err != nil {
			t.Fatalf("OwnerToken保存に失敗: %v", err)
		}

		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			_, _ = createSession(boardID, RoleEditor, "race-guest")
		}()
		go func() {
			defer wg.Done()
			_ = deleteBoardAtomically(boardID, ownerToken, true)
		}()
		wg.Wait()

		if exists, err := rdb.Exists(ctx, fmt.Sprintf(boardMetaKey, boardID)).Result(); err != nil || exists != 0 {
			t.Fatalf("削除後にBoardメタデータが残っている: exists=%d err=%v", exists, err)
		}
	})
}

// TestDeleteBoardAtomicityAndValidation は通常/管理者削除、認証・不存在、Undo履歴(Hash/List)、型不一致時の部分削除抑止、Pub/Sub通知を確認する。
func TestDeleteBoardAtomicityAndValidation(t *testing.T) {
	t.Run("通常削除と管理者削除でPub/Sub通知とUndo履歴Hash/Listが削除される", func(t *testing.T) {
		for _, tc := range []struct {
			name  string
			admin bool
		}{
			{name: "通常削除"},
			{name: "管理者削除", admin: true},
		} {
			t.Run(tc.name, func(t *testing.T) {
				setupTestRedis(t)
				boardID := "storage-atomic-del-" + tc.name
				const ownerToken = "atomic-del-owner"
				seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
				if err := saveOwnerToken(boardID, ownerToken); err != nil {
					t.Fatalf("OwnerToken保存に失敗: %v", err)
				}
				if tc.admin {
					t.Setenv("ADMIN_TOKEN", "ws-test-admin-token")
				}

				hashUndoKey := fmt.Sprintf(boardUndoHistoryKey, boardID, "0")
				listUndoKey := fmt.Sprintf(boardUndoLegacyHistoryKey, boardID, "0", "legacy-guest")
				undoIndexKey := fmt.Sprintf(boardUndoIndexKey, boardID)
				if err := rdb.HSet(ctx, hashUndoKey, "guest-1", `[{"id":"a","undoId":"a"}]`).Err(); err != nil {
					t.Fatalf("Hash Undo履歴作成に失敗: %v", err)
				}
				if err := rdb.RPush(ctx, listUndoKey, "legacy-a").Err(); err != nil {
					t.Fatalf("List Undo履歴作成に失敗: %v", err)
				}
				if err := rdb.SAdd(ctx, undoIndexKey, hashUndoKey, listUndoKey).Err(); err != nil {
					t.Fatalf("UndoIndex登録に失敗: %v", err)
				}

				pubsub := rdb.Subscribe(ctx, boardDeletedChannelName)
				defer pubsub.Close()
				if _, err := pubsub.Receive(ctx); err != nil {
					t.Fatalf("Pub/Sub購読開始に失敗: %v", err)
				}

				rec := performWebSocketTestBoardDelete(boardID, ownerToken, tc.admin)
				if rec.Code != http.StatusOK {
					t.Fatalf("削除ステータス = %d, want %d: %s", rec.Code, http.StatusOK, rec.Body.String())
				}
				for _, key := range []string{hashUndoKey, listUndoKey, undoIndexKey, fmt.Sprintf(boardMetaKey, boardID)} {
					if exists, err := rdb.Exists(ctx, key).Result(); err != nil || exists != 0 {
						t.Fatalf("削除後にキー %q が残っている: exists=%d err=%v", key, exists, err)
					}
				}
				select {
				case msg := <-pubsub.Channel():
					if msg.Payload != boardID {
						t.Fatalf("削除通知payload = %q, want %q", msg.Payload, boardID)
					}
				case <-time.After(5 * time.Second):
					t.Fatal("削除通知を受信できなかった")
				}
			})
		}
	})

	t.Run("OwnerToken不正は403、Board不存在は404を返す", func(t *testing.T) {
		setupTestRedis(t)
		const boardID = "storage-atomic-del-auth"
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
		if err := saveOwnerToken(boardID, "correct-owner"); err != nil {
			t.Fatalf("OwnerToken保存に失敗: %v", err)
		}

		req := httptest.NewRequest(http.MethodPost, "/api/boards/delete",
			strings.NewReader(`{"boardId":"storage-atomic-del-auth","owner_token":"wrong-owner"}`))
		rec := httptest.NewRecorder()
		handleDeleteBoard(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("不正OwnerTokenのステータス = %d, want %d", rec.Code, http.StatusForbidden)
		}
		if exists, err := rdb.Exists(ctx, fmt.Sprintf(boardMetaKey, boardID)).Result(); err != nil || exists != 1 {
			t.Fatalf("403後にBoardが削除された: exists=%d err=%v", exists, err)
		}

		reqMissing := httptest.NewRequest(http.MethodPost, "/api/boards/delete",
			strings.NewReader(`{"boardId":"does-not-exist","owner_token":"any"}`))
		recMissing := httptest.NewRecorder()
		handleDeleteBoard(recMissing, reqMissing)
		if recMissing.Code != http.StatusNotFound {
			t.Fatalf("不存在Boardのステータス = %d, want %d", recMissing.Code, http.StatusNotFound)
		}
	})

	t.Run("Redisキー型不一致時は500を返し部分削除しない", func(t *testing.T) {
		setupTestRedis(t)
		const (
			boardID    = "storage-atomic-del-type-mismatch"
			ownerToken = "type-mismatch-owner"
		)
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
		if err := saveOwnerToken(boardID, ownerToken); err != nil {
			t.Fatalf("OwnerToken保存に失敗: %v", err)
		}
		// boardStateKeyをListではなくStringにして型不一致を発生させる。
		stateKey := fmt.Sprintf(boardStateKey, boardID)
		if err := rdb.Set(ctx, stateKey, "wrong-type", 0).Err(); err != nil {
			t.Fatalf("型不一致データ作成に失敗: %v", err)
		}

		req := httptest.NewRequest(http.MethodPost, "/api/boards/delete",
			strings.NewReader(fmt.Sprintf(`{"boardId":%q,"owner_token":%q}`, boardID, ownerToken)))
		rec := httptest.NewRecorder()
		handleDeleteBoard(rec, req)
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("型不一致削除ステータス = %d, want %d: %s", rec.Code, http.StatusInternalServerError, rec.Body.String())
		}
		for _, key := range []string{fmt.Sprintf(boardMetaKey, boardID), fmt.Sprintf(ownerTokenKey, boardID), stateKey} {
			if exists, err := rdb.Exists(ctx, key).Result(); err != nil || exists != 1 {
				t.Fatalf("型不一致失敗時にキー %q が部分削除された: exists=%d err=%v", key, exists, err)
			}
		}
	})
}
