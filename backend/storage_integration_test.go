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

// TestUpdateBoardStateHistoryOperations は履歴の追加順、undoによる対象削除、clearを確認する。
func TestUpdateBoardStateHistoryOperations(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-history"
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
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

// TestUndoConcurrentWithDrawPreservesUnrelatedMessages はundoと描画追加の競合後も対象外の履歴が残ることを200回確認する。
func TestUndoConcurrentWithDrawPreservesUnrelatedMessages(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-undo-concurrent"
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPublic})
	for iteration := 0; iteration < 200; iteration++ {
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
			t.Fatalf("反復 %d のundo後履歴件数 = %d, want 8: %q", iteration, len(got), got)
		}
		seen := make(map[string]bool, len(got))
		for _, message := range got {
			var item struct {
				ID string `json:"id"`
			}
			if err := json.Unmarshal([]byte(message), &item); err != nil {
				t.Fatalf("反復 %d の履歴JSONが不正: %q: %v", iteration, message, err)
			}
			seen[item.ID] = true
		}
		for draw := 0; draw < 8; draw++ {
			id := fmt.Sprintf("keep-%d-%d", iteration, draw)
			if !seen[id] {
				t.Fatalf("反復 %d でundo対象外の描画 %q が失われた: %q", iteration, id, got)
			}
		}
		if seen["undo-target"] {
			t.Fatalf("反復 %d でundo対象が残った: %q", iteration, got)
		}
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
