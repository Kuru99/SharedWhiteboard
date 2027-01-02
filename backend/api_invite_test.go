//go:build api

package main

import (
	"bytes"
	"fmt"
	"net/http"
	"testing"
	"time"
)

// TestAPI招待作成と使用 は招待の保存内容・有効期限なし設定と、使用時のGuestID発行・本人確認・セッション発行を確認する。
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

	t.Run("GuestID未指定でサーバーがIDとtokenを発行する", func(t *testing.T) {
		useResponse := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/use",
			fmt.Sprintf(`{"invite_token":%q}`, created.InviteToken), nil)
		assertAPITestStatus(t, useResponse, http.StatusOK)
		var used struct {
			AccessToken string      `json:"access_token"`
			Role        Role        `json:"role"`
			Board       BoardPublic `json:"board"`
			GuestID     string      `json:"guest_id"`
			GuestToken  string      `json:"guest_token"`
		}
		decodeAPITestJSON(t, useResponse.body, &used)
		if used.AccessToken == "" || used.Role != RoleViewer || used.Board.ID != board.ID || used.GuestID == "" || used.GuestToken == "" {
			t.Fatalf("招待使用レスポンス = %+v", used)
		}
		for _, field := range []string{`"edit_password"`, `"view_password"`, `"edit_password_hash"`, `"view_password_hash"`, `"owner_id"`} {
			if bytes.Contains(useResponse.body, []byte(field)) {
				t.Errorf("招待使用レスポンスに機密フィールド %s が含まれている", field)
			}
		}
		sessionData, err := rdb.Get(ctx, fmt.Sprintf(sessionKey, used.AccessToken)).Bytes()
		if err != nil {
			t.Fatalf("招待利用者のセッションが保存されていない: %v", err)
		}
		var session Session
		decodeAPITestJSON(t, sessionData, &session)
		if session.BoardID != board.ID || session.Role != RoleViewer || session.GuestID != used.GuestID {
			t.Errorf("招待利用者のセッション = %+v", session)
		}
		ttl, err := rdb.TTL(ctx, fmt.Sprintf(sessionKey, used.AccessToken)).Result()
		if err != nil || ttl <= 0 || ttl > 30*24*time.Hour {
			t.Errorf("招待利用者セッションTTL = %v, want 0より大きく30日以下, err=%v", ttl, err)
		}

		// 発行されたIDとtokenで再参加できる
		rejoin := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/use",
			fmt.Sprintf(`{"invite_token":%q,"guest_id":%q,"guest_token":%q}`, created.InviteToken, used.GuestID, used.GuestToken), nil)
		assertAPITestStatus(t, rejoin, http.StatusOK)
		var rejoinPayload struct {
			GuestID string `json:"guest_id"`
		}
		decodeAPITestJSON(t, rejoin.body, &rejoinPayload)
		if rejoinPayload.GuestID != used.GuestID {
			t.Errorf("招待再使用時のguest_id = %q, want %q", rejoinPayload.GuestID, used.GuestID)
		}

		// 不正なtokenまたはtokenなしでは他人のIDを再利用できない
		for _, body := range []string{
			fmt.Sprintf(`{"invite_token":%q,"guest_id":%q}`, created.InviteToken, used.GuestID),
			fmt.Sprintf(`{"invite_token":%q,"guest_id":%q,"guest_token":"wrong"}`, created.InviteToken, used.GuestID),
		} {
			resp := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/use", body, nil)
			assertAPITestStatus(t, resp, http.StatusUnauthorized)
		}
	})

	t.Run("未登録のGuestIDを指定してもそのまま採用しない", func(t *testing.T) {
		resp := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/use",
			fmt.Sprintf(`{"invite_token":%q,"guest_id":"unregistered-invite-guest"}`, created.InviteToken), nil)
		assertAPITestStatus(t, resp, http.StatusOK)
		var used struct {
			GuestID    string `json:"guest_id"`
			GuestToken string `json:"guest_token"`
		}
		decodeAPITestJSON(t, resp.body, &used)
		if used.GuestID == "" || used.GuestID == "unregistered-invite-guest" || used.GuestToken == "" {
			t.Fatalf("未登録IDが採用されたか新ID/tokenが未発行: %+v", used)
		}
	})
}

// TestAPIViewによる招待作成拒否 はViewerが招待を作成できず、Redisにも招待が保存されないことを確認する。
func TestAPIViewによる招待作成拒否(t *testing.T) {
	server := setupAPITest(t)
	editHash, err := hashPassword("edit")
	if err != nil {
		t.Fatalf("ハッシュ生成に失敗: %v", err)
	}
	viewHash, err := hashPassword("view")
	if err != nil {
		t.Fatalf("ハッシュ生成に失敗: %v", err)
	}
	board := Board{ID: "viewer-invite-board", Title: "Viewer", Visibility: VisibilityPrivate, OwnerID: "owner-a", EditPasswordHash: editHash, ViewPasswordHash: viewHash}
	seedAPITestBoard(t, board)

	joinResponse := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
		fmt.Sprintf(`{"board_id":%q,"password":"view"}`, board.ID), nil)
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
		`{"invite_token":"invalid-token"}`, nil)
	assertAPITestStatus(t, response, http.StatusNotFound)

	for _, pattern := range []string{"whiteboard-invite:*", "whiteboard-session:*", "whiteboard-guest:*"} {
		keys, err := rdb.Keys(ctx, pattern).Result()
		if err != nil || len(keys) != 0 {
			t.Errorf("無効な招待使用後にキー %q が作られた: keys=%v, err=%v", pattern, keys, err)
		}
	}
}

// TestAPI招待使用レート制限 は短時間の過剰リクエストに429とRetry-Afterを返すことを確認する。
func TestAPI招待使用レート制限(t *testing.T) {
	server := setupAPITest(t)
	for i := 0; i < inviteUseIPLimit; i++ {
		resp := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/use",
			`{"invite_token":"invalid-token"}`, nil)
		assertAPITestStatus(t, resp, http.StatusNotFound)
	}
	limitResp := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/use",
		`{"invite_token":"invalid-token"}`, nil)
	assertAPITestStatus(t, limitResp, http.StatusTooManyRequests)
	if limitResp.header.Get("Retry-After") == "" {
		t.Error("429レスポンスにRetry-Afterヘッダーがない")
	}
}
