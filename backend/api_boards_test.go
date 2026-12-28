//go:build api

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"
)

// TestAPIボード作成 は公開・非公開ボードの作成結果、Redis保存内容、一覧登録、作成者セッションを確認する。
func TestAPIボード作成(t *testing.T) {
	tests := []struct {
		name       string
		body       string
		visibility Visibility
		wantStatus int
		wantPublic bool
	}{
		{name: "公開ボード", body: `{"title":"公開","visibility":"public","owner_id":"owner-a"}`, visibility: VisibilityPublic, wantStatus: http.StatusCreated, wantPublic: true},
		{name: "非公開ボード", body: `{"title":"非公開","visibility":"private","owner_id":"owner-a"}`, visibility: VisibilityPrivate, wantStatus: http.StatusCreated},
		{name: "省略時の既定値", body: `{"title":"既定値"}`, visibility: VisibilityPublic, wantStatus: http.StatusCreated, wantPublic: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := setupAPITest(t)
			response := requestAPITest(t, server, http.MethodPost, "/api/boards/create", tt.body, nil)
			assertAPITestStatus(t, response, tt.wantStatus)

			var payload struct {
				Board       Board  `json:"board"`
				AccessToken string `json:"access_token"`
				OwnerToken  string `json:"owner_token"`
			}
			decodeAPITestJSON(t, response.body, &payload)
			if payload.Board.ID == "" || payload.OwnerToken == "" {
				t.Fatalf("作成レスポンスにボードIDまたは作成者トークンがない: %+v", payload)
			}
			if payload.Board.Visibility != tt.visibility {
				t.Errorf("visibility = %q, want %q", payload.Board.Visibility, tt.visibility)
			}
			if tt.wantPublic && (payload.Board.EditPassword != "" || payload.Board.ViewPassword != "") {
				t.Errorf("公開ボードにパスワードが設定されている: %+v", payload.Board)
			}
			if !tt.wantPublic && (payload.Board.EditPassword == "" || payload.Board.ViewPassword == "") {
				t.Errorf("非公開ボードのパスワードが設定されていない: %+v", payload.Board)
			}
			if tt.visibility == VisibilityPrivate && payload.AccessToken == "" {
				t.Error("非公開ボード作成者のセッショントークンが空")
			}
			if tt.visibility == VisibilityPublic && payload.AccessToken != "" {
				t.Errorf("公開ボードのaccess_token = %q, want empty", payload.AccessToken)
			}

			storedData, err := rdb.Get(ctx, fmt.Sprintf(boardMetaKey, payload.Board.ID)).Bytes()
			if err != nil {
				t.Fatalf("ボードメタデータがRedisに保存されていない: %v", err)
			}
			var stored Board
			decodeAPITestJSON(t, storedData, &stored)
			if stored.ID != payload.Board.ID || stored.Title != payload.Board.Title ||
				stored.Visibility != tt.visibility || stored.OwnerID != payload.Board.OwnerID {
				t.Errorf("Redisのボードデータが作成レスポンスと一致しない: %+v", stored)
			}

			ownerHash, err := rdb.Get(ctx, fmt.Sprintf(ownerTokenKey, payload.Board.ID)).Result()
			if err != nil {
				t.Fatalf("作成者トークンのハッシュが保存されていない: %v", err)
			}
			if ownerHash != hashOwnerToken(payload.OwnerToken) {
				t.Error("Redisに保存された作成者トークンのハッシュが一致しない")
			}

			allListed, err := rdb.SIsMember(ctx, allBoardsKey, payload.Board.ID).Result()
			if err != nil || !allListed {
				t.Errorf("全ボード一覧への登録に失敗: listed=%t, err=%v", allListed, err)
			}
			publicListed, err := rdb.SIsMember(ctx, boardsIndexKey, payload.Board.ID).Result()
			if err != nil || publicListed != tt.wantPublic {
				t.Errorf("公開ボード一覧への登録 = %t, want %t, err=%v", publicListed, tt.wantPublic, err)
			}

			if payload.AccessToken != "" {
				sessionData, err := rdb.Get(ctx, fmt.Sprintf(sessionKey, payload.AccessToken)).Bytes()
				if err != nil {
					t.Fatalf("作成者セッションが保存されていない: %v", err)
				}
				var session Session
				decodeAPITestJSON(t, sessionData, &session)
				if session.BoardID != payload.Board.ID || session.Role != RoleEditor || session.GuestID != payload.Board.OwnerID {
					t.Errorf("作成者セッションの内容が不正: %+v", session)
				}
			}
		})
	}
}

// TestAPIボード作成不正リクエスト は不正なJSONを拒否し、ボードを作成しないことを確認する。
func TestAPIボード作成不正リクエスト(t *testing.T) {
	tests := []struct {
		name string
		body string
	}{
		{name: "不正なJSON", body: `{"title":`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := setupAPITest(t)
			response := requestAPITest(t, server, http.MethodPost, "/api/boards/create", tt.body, nil)
			assertAPITestStatus(t, response, http.StatusBadRequest)
			count, err := rdb.SCard(ctx, allBoardsKey).Result()
			if err != nil || count != 0 {
				t.Errorf("不正リクエスト後のボード数 = %d, want 0, err=%v", count, err)
			}
		})
	}
}

// TestAPI不正な公開範囲の作成と空パスワード参加拒否 は不正な公開範囲と空パスワードでの参加を拒否することを確認する。
func TestAPI不正な公開範囲の作成と空パスワード参加拒否(t *testing.T) {
	server := setupAPITest(t)
	response := requestAPITest(t, server, http.MethodPost, "/api/boards/create",
		`{"title":"不正公開範囲","visibility":"unlisted","owner_id":"owner-a"}`, nil)
	assertAPITestStatus(t, response, http.StatusBadRequest)

	if count, err := rdb.SCard(ctx, allBoardsKey).Result(); err != nil || count != 0 {
		t.Fatalf("不正な公開範囲の作成後のボード数 = %d, want 0, err=%v", count, err)
	}
	const joinBoardID = "invalid-visibility"
	seedAPITestBoard(t, Board{
		ID: joinBoardID, Title: "非公開範囲", Visibility: Visibility("unlisted"), OwnerID: "owner-a",
	})
	joinResponse := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
		fmt.Sprintf(`{"board_id":%q,"password":""}`, joinBoardID), nil)
	assertAPITestStatus(t, joinResponse, http.StatusUnauthorized)
	if count, err := rdb.SCard(ctx, allBoardsKey).Result(); err != nil || count != 1 {
		t.Errorf("空パスワード参加確認用データ以外のボード数 = %d, want 1, err=%v", count, err)
	}
}

// TestAPIボード一覧公開範囲 は通常一覧とownerId指定時の公開・非公開ボードの絞り込みを確認する。
func TestAPIボード一覧公開範囲(t *testing.T) {
	server := setupAPITest(t)
	seedAPITestBoard(t, Board{ID: "public-board", Title: "公開", Visibility: VisibilityPublic, OwnerID: "owner-a"})
	seedAPITestBoard(t, Board{ID: "owner-private", Title: "作成者の非公開", Visibility: VisibilityPrivate, OwnerID: "owner-a"})
	seedAPITestBoard(t, Board{ID: "other-private", Title: "他人の非公開", Visibility: VisibilityPrivate, OwnerID: "owner-b"})

	response := requestAPITest(t, server, http.MethodGet, "/api/boards", "", nil)
	assertAPITestStatus(t, response, http.StatusOK)
	var publicList []BoardPublic
	decodeAPITestJSON(t, response.body, &publicList)
	if len(publicList) != 1 || publicList[0].ID != "public-board" {
		t.Errorf("ownerIdなしの一覧 = %+v, 公開ボードのみを期待", publicList)
	}

	response = requestAPITest(t, server, http.MethodGet, "/api/boards?ownerId=owner-a", "", nil)
	assertAPITestStatus(t, response, http.StatusOK)
	var ownerList []BoardPublic
	decodeAPITestJSON(t, response.body, &ownerList)
	seen := make(map[string]bool)
	for _, board := range ownerList {
		seen[board.ID] = true
	}
	if !seen["public-board"] || !seen["owner-private"] || seen["other-private"] {
		t.Errorf("所有者IDによる一覧 = %+v", ownerList)
	}
}

// TestAPI公開情報に含まれるownerIdから非公開ボードを取得できない は公開ボード情報と通常一覧でowner_idが公開されず、非公開ボードも列挙されないことを確認する。
func TestAPI公開情報に含まれるownerIdから非公開ボードを取得できない(t *testing.T) {
	server := setupAPITest(t)
	seedAPITestBoard(t, Board{ID: "public-owner-hint", Title: "公開", Visibility: VisibilityPublic, OwnerID: "private-owner"})
	seedAPITestBoard(t, Board{ID: "secret-board", Title: "秘密", Visibility: VisibilityPrivate, OwnerID: "private-owner"})

	publicResponse := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=public-owner-hint", "", nil)
	assertAPITestStatus(t, publicResponse, http.StatusOK)
	var publicFields map[string]json.RawMessage
	decodeAPITestJSON(t, publicResponse.body, &publicFields)
	if _, exists := publicFields["owner_id"]; exists {
		t.Error("公開ボード情報にowner_idが含まれている")
	}

	listResponse := requestAPITest(t, server, http.MethodGet, "/api/boards", "", nil)
	assertAPITestStatus(t, listResponse, http.StatusOK)
	var boards []map[string]json.RawMessage
	decodeAPITestJSON(t, listResponse.body, &boards)
	if len(boards) != 1 {
		t.Fatalf("通常のボード一覧 = %s, 公開ボード1件を期待", listResponse.body)
	}
	for _, board := range boards {
		var boardID string
		if err := json.Unmarshal(board["id"], &boardID); err != nil {
			t.Fatalf("一覧のboard IDを解析できない: %v", err)
		}
		if boardID != "public-owner-hint" {
			t.Errorf("通常一覧に非公開ボードまたは想定外のボードが含まれる: %s", listResponse.body)
		}
		if _, exists := board["owner_id"]; exists {
			t.Errorf("ボード一覧にowner_idが含まれている: %s", listResponse.body)
		}
	}
}

// TestAPIボード情報取得 は公開情報の内容、パスワード非表示、存在しないIDへの404を確認する。
func TestAPIボード情報取得(t *testing.T) {
	server := setupAPITest(t)
	board := Board{
		ID: "info-board", Title: "情報", Visibility: VisibilityPrivate, OwnerID: "owner-a",
		EditPassword: "edit-secret", ViewPassword: "view-secret",
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}
	seedAPITestBoard(t, board)

	t.Run("正常取得とパスワード非表示", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=info-board", "", nil)
		assertAPITestStatus(t, response, http.StatusOK)
		var public BoardPublic
		decodeAPITestJSON(t, response.body, &public)
		if public.ID != board.ID || public.Title != board.Title {
			t.Errorf("ボード情報 = %+v", public)
		}
		var fields map[string]json.RawMessage
		decodeAPITestJSON(t, response.body, &fields)
		if _, exists := fields["owner_id"]; exists {
			t.Error("レスポンスにowner_idが含まれている")
		}
		if _, exists := fields["edit_password"]; exists {
			t.Error("レスポンスにedit_passwordが含まれている")
		}
		if _, exists := fields["view_password"]; exists {
			t.Error("レスポンスにview_passwordが含まれている")
		}
		if bytes.Contains(response.body, []byte(board.EditPassword)) || bytes.Contains(response.body, []byte(board.ViewPassword)) {
			t.Error("レスポンスにパスワードの値が含まれている")
		}
	})

	t.Run("存在しないID", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=missing", "", nil)
		assertAPITestStatus(t, response, http.StatusNotFound)
	})
}

// TestAPIボード参加とセッション検証 は参加ロール、認証失敗、発行セッションの内容・有効期限を確認する。
func TestAPIボード参加とセッション検証(t *testing.T) {
	server := setupAPITest(t)
	board := Board{
		ID: "join-board", Title: "参加", Visibility: VisibilityPrivate, OwnerID: "owner-a",
		EditPassword: "edit-pass", ViewPassword: "view-pass",
	}
	otherBoard := Board{ID: "other-board", Title: "別ボード", Visibility: VisibilityPrivate, OwnerID: "owner-b", EditPassword: "other-edit", ViewPassword: "other-view"}
	publicBoard := Board{ID: "public-join-board", Title: "公開参加", Visibility: VisibilityPublic, OwnerID: "owner-c"}
	seedAPITestBoard(t, board)
	seedAPITestBoard(t, otherBoard)
	seedAPITestBoard(t, publicBoard)

	t.Run("公開ボードもGuestID付きSessionを発行する", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q,"guest_id":"public-guest"}`, publicBoard.ID), nil)
		assertAPITestStatus(t, response, http.StatusOK)
		var payload struct {
			AccessToken string `json:"access_token"`
			Role        Role   `json:"role"`
		}
		decodeAPITestJSON(t, response.body, &payload)
		if payload.AccessToken == "" || payload.Role != RoleEditor {
			t.Fatalf("公開参加レスポンス = %+v", payload)
		}
		sessionData, err := rdb.Get(ctx, fmt.Sprintf(sessionKey, payload.AccessToken)).Bytes()
		if err != nil {
			t.Fatalf("公開ボードSessionが保存されていない: %v", err)
		}
		var session Session
		decodeAPITestJSON(t, sessionData, &session)
		if session.BoardID != publicBoard.ID || session.Role != RoleEditor || session.GuestID != "public-guest" {
			t.Fatalf("公開ボードSession = %+v", session)
		}
	})

	t.Run("GuestIDなしの参加を拒否する", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q,"password":%q}`, board.ID, board.EditPassword), nil)
		assertAPITestStatus(t, response, http.StatusBadRequest)
	})

	tests := []struct {
		name       string
		boardID    string
		password   string
		wantStatus int
		wantRole   Role
	}{
		{name: "Editor用パスワード", boardID: board.ID, password: board.EditPassword, wantStatus: http.StatusOK, wantRole: RoleEditor},
		{name: "Viewer用パスワード", boardID: board.ID, password: board.ViewPassword, wantStatus: http.StatusOK, wantRole: RoleViewer},
		{name: "誤ったパスワード", boardID: board.ID, password: "wrong", wantStatus: http.StatusUnauthorized},
		{name: "存在しないID", boardID: "missing", password: "anything", wantStatus: http.StatusNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			response := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
				fmt.Sprintf(`{"board_id":%q,"password":%q,"guest_id":"guest-a"}`, tt.boardID, tt.password), nil)
			assertAPITestStatus(t, response, tt.wantStatus)
			if tt.wantRole == "" {
				return
			}
			var payload struct {
				AccessToken string `json:"access_token"`
				Role        Role   `json:"role"`
			}
			decodeAPITestJSON(t, response.body, &payload)
			if payload.Role != tt.wantRole || payload.AccessToken == "" {
				t.Fatalf("参加レスポンス = %+v, role %q とトークンを期待", payload, tt.wantRole)
			}
			sessionData, err := rdb.Get(ctx, fmt.Sprintf(sessionKey, payload.AccessToken)).Bytes()
			if err != nil {
				t.Fatalf("セッションがRedisに保存されていない: %v", err)
			}
			var session Session
			decodeAPITestJSON(t, sessionData, &session)
			if session.BoardID != tt.boardID || session.Role != tt.wantRole || session.GuestID != "guest-a" {
				t.Errorf("保存されたセッション = %+v", session)
			}
			ttl, err := rdb.TTL(ctx, fmt.Sprintf(sessionKey, payload.AccessToken)).Result()
			if err != nil || ttl <= 0 || ttl > 30*24*time.Hour {
				t.Errorf("セッション有効期限 = %v, want 0より大きく30日以下, err=%v", ttl, err)
			}
		})
	}

	t.Run("別ボードのセッション", func(t *testing.T) {
		token, err := createSession(otherBoard.ID, RoleEditor, "guest-b")
		if err != nil {
			t.Fatalf("テスト用セッション作成に失敗: %v", err)
		}
		response := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/create",
			fmt.Sprintf(`{"board_id":%q,"role":"viewer","access_token":%q}`, board.ID, token), nil)
		assertAPITestStatus(t, response, http.StatusForbidden)
	})

	t.Run("無効なセッション", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/create",
			fmt.Sprintf(`{"board_id":%q,"role":"viewer","access_token":"invalid"}`, board.ID), nil)
		assertAPITestStatus(t, response, http.StatusForbidden)
	})

	t.Run("期限切れセッション", func(t *testing.T) {
		token, err := createSession(board.ID, RoleEditor, "guest-a")
		if err != nil {
			t.Fatalf("テスト用セッション作成に失敗: %v", err)
		}
		if err := rdb.PExpire(ctx, fmt.Sprintf(sessionKey, token), 20*time.Millisecond).Err(); err != nil {
			t.Fatalf("セッション期限の設定に失敗: %v", err)
		}
		time.Sleep(50 * time.Millisecond)
		response := requestAPITest(t, server, http.MethodPost, "/api/boards/invite/create",
			fmt.Sprintf(`{"board_id":%q,"role":"viewer","access_token":%q}`, board.ID, token), nil)
		assertAPITestStatus(t, response, http.StatusForbidden)
	})
}

// TestAPI作成者によるボード削除 は作成者の削除成功と、他人による削除拒否・データ保持を確認する。
func TestAPI作成者によるボード削除(t *testing.T) {
	t.Run("作成者は削除できる", func(t *testing.T) {
		server := setupAPITest(t)
		board := Board{ID: "owner-delete", Title: "作成者削除", Visibility: VisibilityPublic, OwnerID: "owner-a"}
		seedAPITestBoard(t, board)
		const ownerToken = "owner-secret"
		if err := saveOwnerToken(board.ID, ownerToken); err != nil {
			t.Fatalf("作成者トークンの保存に失敗: %v", err)
		}
		if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, board.ID), `{"type":"text"}`).Err(); err != nil {
			t.Fatalf("ボード状態の保存に失敗: %v", err)
		}

		response := requestAPITest(t, server, http.MethodPost, "/api/boards/delete",
			fmt.Sprintf(`{"boardId":%q,"owner_token":%q}`, board.ID, ownerToken), nil)
		assertAPITestStatus(t, response, http.StatusOK)
		var result map[string]string
		decodeAPITestJSON(t, response.body, &result)
		if result["status"] != "deleted" {
			t.Errorf("削除レスポンス = %v", result)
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

	t.Run("他人は削除できない", func(t *testing.T) {
		server := setupAPITest(t)
		board := Board{ID: "other-delete", Title: "拒否対象", Visibility: VisibilityPublic, OwnerID: "owner-a"}
		seedAPITestBoard(t, board)
		if err := saveOwnerToken(board.ID, "actual-owner-token"); err != nil {
			t.Fatalf("作成者トークンの保存に失敗: %v", err)
		}

		response := requestAPITest(t, server, http.MethodPost, "/api/boards/delete",
			`{"boardId":"other-delete","owner_token":"wrong-token"}`, nil)
		assertAPITestStatus(t, response, http.StatusForbidden)
		exists, err := rdb.Exists(ctx, fmt.Sprintf(boardMetaKey, board.ID)).Result()
		if err != nil || exists != 1 {
			t.Errorf("拒否後のボード存在 = %d, want 1, err=%v", exists, err)
		}
		response = requestAPITest(t, server, http.MethodGet, "/api/boards", "", nil)
		var remaining []BoardPublic
		decodeAPITestJSON(t, response.body, &remaining)
		if len(remaining) != 1 || remaining[0].ID != board.ID {
			t.Errorf("拒否後の公開一覧 = %+v, ボードを保持する期待", remaining)
		}
	})
}
