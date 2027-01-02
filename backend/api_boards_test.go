//go:build api

package main

import (
	"bytes"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// TestAPIボード作成 は公開・非公開ボードの作成結果、Redis保存内容（パスワードハッシュ化含む）、一覧登録、作成者セッションを確認する。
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
				GuestID     string `json:"guest_id"`
				GuestToken  string `json:"guest_token"`
			}
			decodeAPITestJSON(t, response.body, &payload)
			if payload.Board.ID == "" || payload.OwnerToken == "" {
				t.Fatalf("作成レスポンスにボードIDまたは作成者トークンがない: %+v", payload)
			}
			if payload.Board.Visibility != tt.visibility {
				t.Errorf("visibility = %q, want %q", payload.Board.Visibility, tt.visibility)
			}
			if bytes.Contains(response.body, []byte(`"edit_password_hash"`)) || bytes.Contains(response.body, []byte(`"view_password_hash"`)) {
				t.Errorf("作成レスポンスにパスワードハッシュが含まれている: %s", response.body)
			}
			if tt.wantPublic && (payload.Board.EditPassword != "" || payload.Board.ViewPassword != "") {
				t.Errorf("公開ボードにパスワードが設定されている: %+v", payload.Board)
			}
			if !tt.wantPublic && (payload.Board.EditPassword == "" || payload.Board.ViewPassword == "") {
				t.Errorf("非公開ボードの初回パスワードが設定されていない: %+v", payload.Board)
			}
			if tt.visibility == VisibilityPrivate {
				if payload.AccessToken == "" {
					t.Error("非公開ボード作成者のセッショントークンが空")
				}
				if payload.GuestID == "" || payload.GuestToken == "" {
					t.Fatalf("非公開ボード作成時にサーバー発行のguest_id/guest_tokenがない: %+v", payload)
				}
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
			if tt.visibility == VisibilityPrivate {
				if stored.EditPassword != "" || stored.ViewPassword != "" {
					t.Errorf("Redisに平文パスワードが保存されている: %s", storedData)
				}
				if bytes.Contains(storedData, []byte(payload.Board.EditPassword)) ||
					bytes.Contains(storedData, []byte(payload.Board.ViewPassword)) {
					t.Errorf("RedisのJSONに平文パスワード文字列が含まれている")
				}
				if !strings.HasPrefix(stored.EditPasswordHash, "$pbkdf2-sha256$") ||
					!strings.HasPrefix(stored.ViewPasswordHash, "$pbkdf2-sha256$") {
					t.Errorf("RedisにPBKDF2ハッシュが保存されていない: edit=%q view=%q", stored.EditPasswordHash, stored.ViewPasswordHash)
				}
				if !verifyPasswordHash(payload.Board.EditPassword, stored.EditPasswordHash) {
					t.Error("Redisに保存されたedit_password_hashが初回パスワードと一致しない")
				}
				if !verifyPasswordHash(payload.Board.ViewPassword, stored.ViewPasswordHash) {
					t.Error("Redisに保存されたview_password_hashが初回パスワードと一致しない")
				}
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
				if session.BoardID != payload.Board.ID || session.Role != RoleEditor || session.GuestID != payload.GuestID {
					t.Errorf("作成者セッションの内容が不正: %+v (want guest_id=%q)", session, payload.GuestID)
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
	assertAPITestStatus(t, joinResponse, http.StatusBadRequest)
	if count, err := rdb.SCard(ctx, allBoardsKey).Result(); err != nil || count != 1 {
		t.Errorf("空パスワード参加確認用データ以外のボード数 = %d, want 1, err=%v", count, err)
	}
}

// TestAPIボード一覧公開範囲 はGET /api/boardsがownerIdを指定しても公開ボードのみ返し、
// POST /api/boards/mineが正しいowner_tokenを持つ自分の非公開ボードのみ返すことを確認する。
func TestAPIボード一覧公開範囲(t *testing.T) {
	server := setupAPITest(t)
	seedAPITestBoard(t, Board{ID: "public-board", Title: "公開", Visibility: VisibilityPublic, OwnerID: "owner-a"})
	seedAPITestBoard(t, Board{ID: "owner-private", Title: "作成者の非公開", Visibility: VisibilityPrivate, OwnerID: "owner-a", EditPassword: "ep1", ViewPassword: "vp1"})
	seedAPITestBoard(t, Board{ID: "other-private", Title: "他人の非公開", Visibility: VisibilityPrivate, OwnerID: "owner-b", EditPassword: "ep2", ViewPassword: "vp2"})

	const ownerAToken = "owner-a-secret"
	const ownerBToken = "owner-b-secret"
	if err := saveOwnerToken("owner-private", ownerAToken); err != nil {
		t.Fatalf("owner-aトークンの保存に失敗: %v", err)
	}
	if err := saveOwnerToken("other-private", ownerBToken); err != nil {
		t.Fatalf("owner-bトークンの保存に失敗: %v", err)
	}

	t.Run("GETはownerIdなしでもありでも公開ボードのみ返す", func(t *testing.T) {
		for _, path := range []string{"/api/boards", "/api/boards?ownerId=owner-a"} {
			response := requestAPITest(t, server, http.MethodGet, path, "", nil)
			assertAPITestStatus(t, response, http.StatusOK)
			var list []BoardPublic
			decodeAPITestJSON(t, response.body, &list)
			if len(list) != 1 || list[0].ID != "public-board" {
				t.Errorf("%s の一覧 = %+v, 公開ボードのみを期待", path, list)
			}
		}
	})

	t.Run("POST mineは正しいowner_tokenの非公開ボードのみ返す", func(t *testing.T) {
		body := fmt.Sprintf(`{"owner_tokens":{"owner-private":%q}}`, ownerAToken)
		response := requestAPITest(t, server, http.MethodPost, "/api/boards/mine", body, nil)
		assertAPITestStatus(t, response, http.StatusOK)
		var list []BoardPublic
		decodeAPITestJSON(t, response.body, &list)
		seen := make(map[string]bool)
		for _, b := range list {
			seen[b.ID] = true
		}
		if !seen["public-board"] || !seen["owner-private"] || seen["other-private"] {
			t.Errorf("mine一覧 = %+v", list)
		}
		for _, secret := range []string{"edit_password", "view_password", "edit_password_hash", "view_password_hash", "owner_id", ownerAToken, "ep1", "vp1"} {
			if bytes.Contains(response.body, []byte(secret)) {
				t.Errorf("mineレスポンスに機密値 %q が含まれている", secret)
			}
		}
	})

	t.Run("POST mineは不正なtokenや他人のボードのtokenでは非公開ボードを返さない", func(t *testing.T) {
		cases := []string{
			`{"owner_tokens":{"owner-private":"wrong-token"}}`,
			fmt.Sprintf(`{"owner_tokens":{"owner-private":%q}}`, ownerBToken),
			`{"owner_tokens":{}}`,
		}
		for _, body := range cases {
			response := requestAPITest(t, server, http.MethodPost, "/api/boards/mine", body, nil)
			assertAPITestStatus(t, response, http.StatusOK)
			var list []BoardPublic
			decodeAPITestJSON(t, response.body, &list)
			if len(list) != 1 || list[0].ID != "public-board" {
				t.Errorf("body=%s の一覧 = %+v, 公開ボードのみを期待", body, list)
			}
		}
	})

	t.Run("POST mineのメソッド制限と不正JSON", func(t *testing.T) {
		resp := requestAPITest(t, server, http.MethodGet, "/api/boards/mine", "", nil)
		assertAPITestStatus(t, resp, http.StatusMethodNotAllowed)

		resp = requestAPITest(t, server, http.MethodPost, "/api/boards/mine", `{"owner_tokens":`, nil)
		assertAPITestStatus(t, resp, http.StatusBadRequest)
	})
}

// TestAPI公開情報に含まれるownerIdから非公開ボードを取得できない は公開ボード情報と通常一覧でowner_idが公開されず、非公開ボードも列挙されないことを確認する。
func TestAPI公開情報に含まれるownerIdから非公開ボードを取得できない(t *testing.T) {
	server := setupAPITest(t)
	seedAPITestBoard(t, Board{ID: "public-owner-hint", Title: "公開", Visibility: VisibilityPublic, OwnerID: "private-owner"})
	seedAPITestBoard(t, Board{ID: "secret-board", Title: "秘密", Visibility: VisibilityPrivate, OwnerID: "private-owner"})

	publicResponse := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=public-owner-hint", "", nil)
	assertAPITestStatus(t, publicResponse, http.StatusOK)
	var publicFields map[string]interface{}
	decodeAPITestJSON(t, publicResponse.body, &publicFields)
	if _, exists := publicFields["owner_id"]; exists {
		t.Error("公開ボード情報にowner_idが含まれている")
	}

	listResponse := requestAPITest(t, server, http.MethodGet, "/api/boards", "", nil)
	assertAPITestStatus(t, listResponse, http.StatusOK)
	var boards []map[string]interface{}
	decodeAPITestJSON(t, listResponse.body, &boards)
	if len(boards) != 1 {
		t.Fatalf("通常のボード一覧 = %s, 公開ボード1件を期待", listResponse.body)
	}
	if boards[0]["id"] != "public-owner-hint" {
		t.Errorf("通常一覧に非公開ボードまたは想定外のボードが含まれる: %s", listResponse.body)
	}
	if _, exists := boards[0]["owner_id"]; exists {
		t.Errorf("ボード一覧にowner_idが含まれている: %s", listResponse.body)
	}
}

// TestAPIボード情報取得 は非公開ボードへの認証必須、有効なOwner/Accessトークンでの取得、パスワード・ハッシュ非表示、存在しないIDへの404を確認する。
func TestAPIボード情報取得(t *testing.T) {
	server := setupAPITest(t)
	editHash, err := hashPassword("edit-secret")
	if err != nil {
		t.Fatalf("ハッシュ生成に失敗: %v", err)
	}
	viewHash, err := hashPassword("view-secret")
	if err != nil {
		t.Fatalf("ハッシュ生成に失敗: %v", err)
	}
	board := Board{
		ID: "info-board", Title: "非公開情報", Visibility: VisibilityPrivate, OwnerID: "owner-a",
		EditPasswordHash: editHash, ViewPasswordHash: viewHash,
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}
	publicBoard := Board{
		ID: "public-info-board", Title: "公開情報", Visibility: VisibilityPublic, OwnerID: "owner-a",
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}
	seedAPITestBoard(t, board)
	seedAPITestBoard(t, publicBoard)
	const ownerToken = "info-owner-token"
	if err := saveOwnerToken(board.ID, ownerToken); err != nil {
		t.Fatalf("owner_tokenの保存に失敗: %v", err)
	}
	accessToken, err := createSession(board.ID, RoleViewer, "guest-info-viewer")
	if err != nil {
		t.Fatalf("テスト用セッションの作成に失敗: %v", err)
	}

	assertNoSensitiveFields := func(t *testing.T, body []byte) {
		t.Helper()
		var fields map[string]interface{}
		decodeAPITestJSON(t, body, &fields)
		for _, key := range []string{"owner_id", "edit_password", "view_password", "edit_password_hash", "view_password_hash"} {
			if _, exists := fields[key]; exists {
				t.Errorf("レスポンスに %q が含まれている", key)
			}
		}
		for _, secret := range []string{"edit-secret", "view-secret", editHash, viewHash} {
			if bytes.Contains(body, []byte(secret)) {
				t.Errorf("レスポンスに機密値が含まれている")
			}
		}
	}

	t.Run("公開ボードは認証なしで取得できる", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=public-info-board", "", nil)
		assertAPITestStatus(t, response, http.StatusOK)
		assertNoSensitiveFields(t, response.body)
	})

	t.Run("非公開ボードは未認証なら401を返す", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=info-board", "", nil)
		assertAPITestStatus(t, response, http.StatusUnauthorized)
		if bytes.Contains(response.body, []byte(board.Title)) {
			t.Error("未認証レスポンスに非公開ボードのタイトルが漏れている")
		}
	})

	t.Run("非公開ボードは不正なトークンなら401を返す", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=info-board", "", map[string]string{
			"X-Owner-Token":  "wrong-owner-token",
			"X-Access-Token": "wrong-access-token",
		})
		assertAPITestStatus(t, response, http.StatusUnauthorized)
	})

	t.Run("有効なX-Owner-Tokenで取得でき機密値を含まない", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=info-board", "", map[string]string{
			"X-Owner-Token": ownerToken,
		})
		assertAPITestStatus(t, response, http.StatusOK)
		var public BoardPublic
		decodeAPITestJSON(t, response.body, &public)
		if public.ID != board.ID || public.Title != board.Title {
			t.Errorf("ボード情報 = %+v", public)
		}
		assertNoSensitiveFields(t, response.body)
	})

	t.Run("有効なX-Access-Tokenで取得でき機密値を含まない", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=info-board", "", map[string]string{
			"X-Access-Token": accessToken,
		})
		assertAPITestStatus(t, response, http.StatusOK)
		var public BoardPublic
		decodeAPITestJSON(t, response.body, &public)
		if public.ID != board.ID || public.Title != board.Title {
			t.Errorf("ボード情報 = %+v", public)
		}
		assertNoSensitiveFields(t, response.body)
	})

	t.Run("存在しないID", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodGet, "/api/boards/info?boardId=missing", "", nil)
		assertAPITestStatus(t, response, http.StatusNotFound)
	})
}

// TestAPIボード参加とセッション検証 は参加ロール、ハッシュ化/旧平文パスワード移行、GuestID発行/再利用/拒否、認証失敗を確認する。
func TestAPIボード参加とセッション検証(t *testing.T) {
	server := setupAPITest(t)
	editHash, err := hashPassword("edit-pass")
	if err != nil {
		t.Fatalf("ハッシュ生成に失敗: %v", err)
	}
	viewHash, err := hashPassword("view-pass")
	if err != nil {
		t.Fatalf("ハッシュ生成に失敗: %v", err)
	}
	board := Board{
		ID: "join-board", Title: "参加", Visibility: VisibilityPrivate, OwnerID: "owner-a",
		EditPasswordHash: editHash, ViewPasswordHash: viewHash,
	}
	legacyBoard := Board{
		ID: "legacy-join-board", Title: "旧形式参加", Visibility: VisibilityPrivate, OwnerID: "owner-a",
		EditPassword: "legacy-edit", ViewPassword: "legacy-view",
	}
	otherBoard := Board{ID: "other-board", Title: "別ボード", Visibility: VisibilityPrivate, OwnerID: "owner-b", EditPasswordHash: editHash, ViewPasswordHash: viewHash}
	publicBoard := Board{ID: "public-join-board", Title: "公開参加", Visibility: VisibilityPublic, OwnerID: "owner-c"}
	seedAPITestBoard(t, board)
	seedAPITestBoard(t, legacyBoard)
	seedAPITestBoard(t, otherBoard)
	seedAPITestBoard(t, publicBoard)

	t.Run("公開ボードはGuestID未指定でもサーバー発行IDとtokenを返す", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q}`, publicBoard.ID), nil)
		assertAPITestStatus(t, response, http.StatusOK)
		var payload struct {
			AccessToken string `json:"access_token"`
			Role        Role   `json:"role"`
			GuestID     string `json:"guest_id"`
			GuestToken  string `json:"guest_token"`
		}
		decodeAPITestJSON(t, response.body, &payload)
		if payload.AccessToken == "" || payload.Role != RoleEditor || payload.GuestID == "" || payload.GuestToken == "" {
			t.Fatalf("公開参加レスポンス = %+v", payload)
		}
		sessionData, err := rdb.Get(ctx, fmt.Sprintf(sessionKey, payload.AccessToken)).Bytes()
		if err != nil {
			t.Fatalf("公開ボードSessionが保存されていない: %v", err)
		}
		var session Session
		decodeAPITestJSON(t, sessionData, &session)
		if session.BoardID != publicBoard.ID || session.Role != RoleEditor || session.GuestID != payload.GuestID {
			t.Fatalf("公開ボードSession = %+v", session)
		}

		// 発行されたIDとtokenで再参加できる
		rejoin := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q,"guest_id":%q,"guest_token":%q}`, publicBoard.ID, payload.GuestID, payload.GuestToken), nil)
		assertAPITestStatus(t, rejoin, http.StatusOK)
		var rejoinPayload struct {
			GuestID    string `json:"guest_id"`
			GuestToken string `json:"guest_token"`
		}
		decodeAPITestJSON(t, rejoin.body, &rejoinPayload)
		if rejoinPayload.GuestID != payload.GuestID {
			t.Errorf("再参加時のguest_id = %q, want %q", rejoinPayload.GuestID, payload.GuestID)
		}
		if rejoinPayload.GuestToken != "" {
			t.Errorf("再参加時はguest_tokenが再発行されない想定だが %q が返った", rejoinPayload.GuestToken)
		}
	})

	t.Run("未登録のGuestIDを指定してもそのIDをそのまま採用しない", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q,"guest_id":"unregistered-spoof-id"}`, publicBoard.ID), nil)
		assertAPITestStatus(t, response, http.StatusOK)
		var payload struct {
			GuestID    string `json:"guest_id"`
			GuestToken string `json:"guest_token"`
		}
		decodeAPITestJSON(t, response.body, &payload)
		if payload.GuestID == "" || payload.GuestID == "unregistered-spoof-id" || payload.GuestToken == "" {
			t.Fatalf("未登録IDが採用されたか新ID/tokenが未発行: %+v", payload)
		}
	})

	t.Run("旧形式平文パスワードで認証成功後にハッシュ化され平文が消去される", func(t *testing.T) {
		response := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q,"password":"legacy-edit"}`, legacyBoard.ID), nil)
		assertAPITestStatus(t, response, http.StatusOK)
		var payload struct {
			Role Role `json:"role"`
		}
		decodeAPITestJSON(t, response.body, &payload)
		if payload.Role != RoleEditor {
			t.Fatalf("role = %q, want %q", payload.Role, RoleEditor)
		}

		storedData, err := rdb.Get(ctx, fmt.Sprintf(boardMetaKey, legacyBoard.ID)).Bytes()
		if err != nil {
			t.Fatalf("移行後のボード取得に失敗: %v", err)
		}
		var migrated Board
		decodeAPITestJSON(t, storedData, &migrated)
		if migrated.EditPassword != "" || migrated.ViewPassword != "" {
			t.Errorf("移行後も平文パスワードが残っている: %s", storedData)
		}
		if !verifyPasswordHash("legacy-edit", migrated.EditPasswordHash) ||
			!verifyPasswordHash("legacy-view", migrated.ViewPasswordHash) {
			t.Errorf("移行後のハッシュ検証に失敗: %+v", migrated)
		}
	})

	tests := []struct {
		name       string
		boardID    string
		password   string
		wantStatus int
		wantRole   Role
	}{
		{name: "Editor用パスワード", boardID: board.ID, password: "edit-pass", wantStatus: http.StatusOK, wantRole: RoleEditor},
		{name: "Viewer用パスワード", boardID: board.ID, password: "view-pass", wantStatus: http.StatusOK, wantRole: RoleViewer},
		{name: "誤ったパスワード", boardID: board.ID, password: "wrong", wantStatus: http.StatusUnauthorized},
		{name: "存在しないID", boardID: "missing", password: "anything", wantStatus: http.StatusNotFound},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			const guestID = "guest-a-fixed"
			const guestToken = "guest-a-secret-token"
			seedAPITestGuestIdentity(t, guestID, guestToken)

			response := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
				fmt.Sprintf(`{"board_id":%q,"password":%q,"guest_id":%q,"guest_token":%q}`, tt.boardID, tt.password, guestID, guestToken), nil)
			assertAPITestStatus(t, response, tt.wantStatus)
			if tt.wantRole == "" {
				return
			}
			var payload struct {
				AccessToken string `json:"access_token"`
				Role        Role   `json:"role"`
				GuestID     string `json:"guest_id"`
			}
			decodeAPITestJSON(t, response.body, &payload)
			if payload.Role != tt.wantRole || payload.AccessToken == "" || payload.GuestID != guestID {
				t.Fatalf("参加レスポンス = %+v, role %q と guest_id %q を期待", payload, tt.wantRole, guestID)
			}
			sessionData, err := rdb.Get(ctx, fmt.Sprintf(sessionKey, payload.AccessToken)).Bytes()
			if err != nil {
				t.Fatalf("セッションがRedisに保存されていない: %v", err)
			}
			var session Session
			decodeAPITestJSON(t, sessionData, &session)
			if session.BoardID != tt.boardID || session.Role != tt.wantRole || session.GuestID != guestID {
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

// TestAPIGuestIDなりすまし防止 は公開・非公開ボードの両方で他人のGuestIDを乗っ取れないことを確認する。
func TestAPIGuestIDなりすまし防止(t *testing.T) {
	server := setupAPITest(t)
	editHash, err := hashPassword("edit-secret")
	if err != nil {
		t.Fatalf("ハッシュ生成に失敗: %v", err)
	}
	publicBoard := Board{ID: "spoof-public", Title: "公開", Visibility: VisibilityPublic, OwnerID: "owner-a"}
	privateBoard := Board{ID: "spoof-private", Title: "非公開", Visibility: VisibilityPrivate, OwnerID: "owner-a", EditPasswordHash: editHash}
	seedAPITestBoard(t, publicBoard)
	seedAPITestBoard(t, privateBoard)

	const victimID = "guest-victim"
	const victimToken = "victim-secret-token"
	seedAPITestGuestIdentity(t, victimID, victimToken)

	cases := []struct {
		name string
		body string
	}{
		{name: "公開ボードでtokenなし", body: fmt.Sprintf(`{"board_id":%q,"guest_id":%q}`, publicBoard.ID, victimID)},
		{name: "公開ボードで不正token", body: fmt.Sprintf(`{"board_id":%q,"guest_id":%q,"guest_token":"wrong"}`, publicBoard.ID, victimID)},
		{name: "非公開ボードでtokenなし", body: fmt.Sprintf(`{"board_id":%q,"password":"edit-secret","guest_id":%q}`, privateBoard.ID, victimID)},
		{name: "非公開ボードで不正token", body: fmt.Sprintf(`{"board_id":%q,"password":"edit-secret","guest_id":%q,"guest_token":"wrong"}`, privateBoard.ID, victimID)},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp := requestAPITest(t, server, http.MethodPost, "/api/boards/join", tc.body, nil)
			assertAPITestStatus(t, resp, http.StatusUnauthorized)
		})
	}
	// 攻撃で被害者向けSessionが発行されていないことを確認
	sessions, err := rdb.Keys(ctx, "whiteboard-session:*").Result()
	if err != nil {
		t.Fatalf("セッション一覧取得に失敗: %v", err)
	}
	if len(sessions) != 0 {
		t.Errorf("なりすまし拒否後にSessionが作成されている: %v", sessions)
	}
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

// TestAPIGuestTokenTTLAndRateLimit はGuest TokenのTTL設定・更新とパスワード失敗レート制限を確認する。
func TestAPIGuestTokenTTLAndRateLimit(t *testing.T) {
	t.Run("GuestTokenのTTL設定と正当な再利用時のみ延長", func(t *testing.T) {
		server := setupAPITest(t)
		board := Board{ID: "ttl-public", Title: "TTL", Visibility: VisibilityPublic, OwnerID: "owner-a"}
		seedAPITestBoard(t, board)

		resp := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q}`, board.ID), nil)
		assertAPITestStatus(t, resp, http.StatusOK)
		var joined struct {
			GuestID    string `json:"guest_id"`
			GuestToken string `json:"guest_token"`
		}
		decodeAPITestJSON(t, resp.body, &joined)

		key := fmt.Sprintf(guestTokenKey, joined.GuestID)
		ttl, err := rdb.TTL(ctx, key).Result()
		if err != nil || ttl <= 0 || ttl > guestTokenTTL {
			t.Fatalf("新規発行GuestTokenのTTL = %v, want (0, %v], err=%v", ttl, guestTokenTTL, err)
		}

		// TTLを短くしてから不正トークンを送っても延長されない
		if err := rdb.Expire(ctx, key, 10*time.Minute).Err(); err != nil {
			t.Fatalf("TTL短縮に失敗: %v", err)
		}
		badResp := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q,"guest_id":%q,"guest_token":"wrong"}`, board.ID, joined.GuestID), nil)
		assertAPITestStatus(t, badResp, http.StatusUnauthorized)
		afterBadTTL, err := rdb.TTL(ctx, key).Result()
		if err != nil || afterBadTTL > 11*time.Minute {
			t.Errorf("不正トークン送信後にTTLが延長された: %v, err=%v", afterBadTTL, err)
		}

		// 正当なトークン送信時はTTLが延長される
		goodResp := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q,"guest_id":%q,"guest_token":%q}`, board.ID, joined.GuestID, joined.GuestToken), nil)
		assertAPITestStatus(t, goodResp, http.StatusOK)
		afterGoodTTL, err := rdb.TTL(ctx, key).Result()
		if err != nil || afterGoodTTL <= time.Hour {
			t.Errorf("正当トークン送信後にTTLが延長されていない: %v, err=%v", afterGoodTTL, err)
		}
	})

	t.Run("プライベートパスワード連続失敗で429とRetry-Afterを返す", func(t *testing.T) {
		server := setupAPITest(t)
		editHash, err := hashPassword("correct-pass")
		if err != nil {
			t.Fatalf("ハッシュ生成に失敗: %v", err)
		}
		board := Board{ID: "rl-private", Title: "RL", Visibility: VisibilityPrivate, OwnerID: "owner-a", EditPasswordHash: editHash}
		seedAPITestBoard(t, board)

		// 上限（joinPasswordIPBoardLimit回）まではHTTP 401を返す
		for i := 0; i < joinPasswordIPBoardLimit; i++ {
			resp := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
				fmt.Sprintf(`{"board_id":%q,"password":"wrong"}`, board.ID), nil)
			assertAPITestStatus(t, resp, http.StatusUnauthorized)
		}
		// 上限超過（joinPasswordIPBoardLimit+1回目）でHTTP 429とRetry-Afterを返す
		limitResp := requestAPITest(t, server, http.MethodPost, "/api/boards/join",
			fmt.Sprintf(`{"board_id":%q,"password":"wrong"}`, board.ID), nil)
		assertAPITestStatus(t, limitResp, http.StatusTooManyRequests)
		if limitResp.header.Get("Retry-After") == "" {
			t.Error("429レスポンスにRetry-Afterヘッダーがない")
		}
	})

	t.Run("パスワード移行CASは削除済みボードを復活させない", func(t *testing.T) {
		setupAPITest(t)
		legacy := Board{
			ID:           "cas-deleted-board",
			Title:        "旧ボード",
			Visibility:   VisibilityPrivate,
			EditPassword: "legacy-edit",
			ViewPassword: "legacy-view",
			OwnerID:      "owner-a",
		}
		seedAPITestBoard(t, legacy)
		board, raw, err := getBoardWithRaw(legacy.ID)
		if err != nil || board == nil {
			t.Fatalf("getBoardWithRaw failed: board=%v err=%v", board, err)
		}
		if err := rdb.Del(ctx, fmt.Sprintf(boardMetaKey, legacy.ID)).Err(); err != nil {
			t.Fatalf("削除に失敗: %v", err)
		}
		if err := migrateLegacyBoardPasswords(board, raw); err != nil {
			t.Fatalf("削除済みボード移行で予期しないエラー: %v", err)
		}
		exists, err := rdb.Exists(ctx, fmt.Sprintf(boardMetaKey, legacy.ID)).Result()
		if err != nil || exists != 0 {
			t.Errorf("削除済みボードが移行処理で復活した: exists=%d err=%v", exists, err)
		}
	})
}
