//go:build api

package main

import (
	"fmt"
	"net/http"
	"testing"
	"time"
)

// TestAPI招待作成と使用 は招待の保存内容・有効期限なし設定と、使用後のセッション発行を確認する。
func TestAPI招待作成と使用(t *testing.T) {
	server := setupAPITest(t)
	board := Board{ID: "invite-board", Title: "招待対象", Visibility: VisibilityPrivate, OwnerID: "owner-a"}
	seedAPITestBoard(t, board)
	editorToken, err := createSession(board.ID, RoleEditor, board.OwnerID)
	if err != nil {
		t.Fatalf("Editorセッションの作成に失敗: %v", err)
	}

	createResponse := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/create",
		fmt.Sprintf(`{"board_id":%q,"role":"viewer","access_token":%q}`, board.ID, editorToken), nil)
	assertAPITestStatus(t, createResponse, http.StatusOK)
	var created struct {
		InviteToken string `json:"invite_token"`
	}
	decodeAPITestJSON(t, createResponse.body, &created)
	if created.InviteToken == "" {
		t.Fatal("招待トークンが空")
	}

	inviteKey := fmt.Sprintf(inviteTokenKey, created.InviteToken)
	inviteData, err := rdb.Get(ctx, inviteKey).Bytes()
	if err != nil {
		t.Fatalf("招待トークンがRedisに保存されていない: %v", err)
	}
	var storedInvite InviteToken
	decodeAPITestJSON(t, inviteData, &storedInvite)
	if storedInvite.BoardID != board.ID || storedInvite.Role != RoleViewer {
		t.Errorf("保存された招待 = %+v", storedInvite)
	}
	inviteTTL, err := rdb.TTL(ctx, inviteKey).Result()
	if err != nil || inviteTTL != -1 {
		t.Errorf("招待トークンTTL = %v, want -1 (期限なし), err=%v", inviteTTL, err)
	}

	useResponse := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/use",
		fmt.Sprintf(`{"invite_token":%q,"guest_id":"guest-c"}`, created.InviteToken), nil)
	assertAPITestStatus(t, useResponse, http.StatusOK)
	var used struct {
		AccessToken string      `json:"access_token"`
		Role        Role        `json:"role"`
		Board       BoardPublic `json:"board"`
	}
	decodeAPITestJSON(t, useResponse.body, &used)
	if used.AccessToken == "" || used.Role != RoleViewer || used.Board.ID != board.ID {
		t.Fatalf("招待使用レスポンス = %+v", used)
	}
	sessionData, err := rdb.Get(ctx, fmt.Sprintf(sessionKey, used.AccessToken)).Bytes()
	if err != nil {
		t.Fatalf("招待利用者のセッションが保存されていない: %v", err)
	}
	var session Session
	decodeAPITestJSON(t, sessionData, &session)
	if session.BoardID != board.ID || session.Role != RoleViewer || session.GuestID != "guest-c" {
		t.Errorf("招待利用者のセッション = %+v", session)
	}
	ttl, err := rdb.TTL(ctx, fmt.Sprintf(sessionKey, used.AccessToken)).Result()
	if err != nil || ttl <= 0 || ttl > 30*24*time.Hour {
		t.Errorf("招待利用者セッションTTL = %v, want 0より大きく30日以下, err=%v", ttl, err)
	}

	emptyGuestResponse := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/use",
		fmt.Sprintf(`{"invite_token":%q,"guest_id":" "}`, created.InviteToken), nil)
	assertAPITestStatus(t, emptyGuestResponse, http.StatusBadRequest)
}

// TestAPIViewによる招待作成拒否 はViewerが招待を作成できず、Redisにも招待が保存されないことを確認する。
func TestAPIViewによる招待作成拒否(t *testing.T) {
	server := setupAPITest(t)
	board := Board{ID: "viewer-invite-board", Title: "Viewer", Visibility: VisibilityPrivate, OwnerID: "owner-a", EditPassword: "edit", ViewPassword: "view"}
	seedAPITestBoard(t, board)

	joinResponse := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
		fmt.Sprintf(`{"board_id":%q,"password":%q,"guest_id":"viewer-a"}`, board.ID, board.ViewPassword), nil)
	assertAPITestStatus(t, joinResponse, http.StatusOK)
	var joined struct {
		AccessToken string `json:"access_token"`
		Role        Role   `json:"role"`
	}
	decodeAPITestJSON(t, joinResponse.body, &joined)
	if joined.Role != RoleViewer || joined.AccessToken == "" {
		t.Fatalf("Viewer参加レスポンス = %+v", joined)
	}

	response := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/create",
		fmt.Sprintf(`{"board_id":%q,"role":"viewer","access_token":%q}`, board.ID, joined.AccessToken), nil)
	assertAPITestStatus(t, response, http.StatusForbidden)

	keys, err := rdb.Keys(ctx, "whiteboard-invite:*").Result()
	if err != nil {
		t.Fatalf("招待トークン一覧の取得に失敗: %v", err)
	}
	if len(keys) != 0 {
		t.Errorf("拒否されたViewerが招待トークンを作成した: %v", keys)
	}
}

// TestAPI無効な招待トークン は未登録トークンを404で拒否し、Redisに余分なキーを作らないことを確認する。
func TestAPI無効な招待トークン(t *testing.T) {
	server := setupAPITest(t)
	response := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/use",
		`{"invite_token":"invalid-token","guest_id":"guest-a"}`, nil)
	assertAPITestStatus(t, response, http.StatusNotFound)

	count, err := rdb.DBSize(ctx).Result()
	if err != nil || count != 0 {
		t.Errorf("無効な招待使用後のRedisキー数 = %d, want 0, err=%v", count, err)
	}
}
