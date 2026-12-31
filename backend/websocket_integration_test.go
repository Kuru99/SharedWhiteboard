//go:build integration

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const wsTestOrigin = "https://kuru99.github.io"

func setupWebSocketIntegration(t *testing.T) *httptest.Server {
	t.Helper()
	setupTestRedis(t)
	startRedisPubSubForTest(t)

	var handlers sync.WaitGroup
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		handlers.Add(1)
		defer handlers.Done()
		handleConnections(w, r)
	})
	server := httptest.NewServer(mux)
	t.Cleanup(func() {
		server.Close()
		done := make(chan struct{})
		go func() {
			handlers.Wait()
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("WebSocketハンドラが終了しなかった")
		}
	})
	return server
}

func startRedisPubSubForTest(t *testing.T) {
	t.Helper()
	subscriber := rdb
	done := make(chan struct{})
	go func() {
		handleRedisPubSub()
		close(done)
	}()

	t.Cleanup(func() {
		if err := subscriber.Close(); err != nil {
			t.Errorf("Pub/Sub用Redis接続の終了に失敗: %v", err)
		}
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("Redis購読goroutineが終了しなかった")
		}
	})

	deadline := time.Now().Add(5 * time.Second)
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		subscribers, err := rdb.PubSubNumSub(ctx, channelName, boardDeletedChannelName).Result()
		if err != nil {
			t.Fatalf("Pub/Sub購読数の確認に失敗: %v", err)
		}
		if subscribers[channelName] == 1 && subscribers[boardDeletedChannelName] == 1 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("Pub/Sub購読が開始されなかった: %v", subscribers)
		}
		<-ticker.C
	}
}

func seedWebSocketBoard(t *testing.T, board Board) {
	t.Helper()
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

func dialWebSocketTest(t *testing.T, server *httptest.Server, boardID, accessToken string) (*websocket.Conn, *http.Response, error) {
	t.Helper()

	target, err := url.Parse(server.URL)
	if err != nil {
		t.Fatalf("テストサーバーURLの解析に失敗: %v", err)
	}
	target.Scheme = "ws"
	target.Path = "/ws"
	query := target.Query()
	query.Set("boardId", boardID)
	if accessToken != "" {
		query.Set("accessToken", accessToken)
	}
	target.RawQuery = query.Encode()

	headers := http.Header{}
	headers.Set("Origin", wsTestOrigin)
	return websocket.DefaultDialer.Dial(target.String(), headers)
}

func dialWebSocketAsGuestTest(t *testing.T, server *httptest.Server, boardID, guestID string) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	token, err := createSession(boardID, RoleEditor, guestID)
	if err != nil {
		t.Fatalf("Guest %q のSession作成に失敗: %v", guestID, err)
	}
	return dialWebSocketTest(t, server, boardID, token)
}

func readWebSocketJSON(t *testing.T, conn *websocket.Conn) map[string]interface{} {
	t.Helper()
	if err := conn.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatalf("WebSocket受信期限の設定に失敗: %v", err)
	}
	_, message, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("WebSocketメッセージの受信に失敗: %v", err)
	}
	var value map[string]interface{}
	if err := json.Unmarshal(message, &value); err != nil {
		t.Fatalf("WebSocketメッセージのJSON解析に失敗: %s: %v", message, err)
	}
	return value
}

func assertWebSocketRole(t *testing.T, conn *websocket.Conn, want Role) {
	t.Helper()
	message := readWebSocketJSON(t, conn)
	if message["type"] != "role" || message["role"] != string(want) {
		t.Fatalf("WebSocket初回roleメッセージ = %v, want role %q", message, want)
	}
	syncMessage := readWebSocketJSON(t, conn)
	if syncMessage["type"] != "sync_complete" {
		t.Fatalf("初期同期完了メッセージ = %v, want type sync_complete", syncMessage)
	}
}

func writeWebSocketJSON(t *testing.T, conn *websocket.Conn, message string) {
	t.Helper()
	if err := conn.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatalf("WebSocket送信期限の設定に失敗: %v", err)
	}
	if err := conn.WriteMessage(websocket.TextMessage, []byte(message)); err != nil {
		t.Fatalf("WebSocketメッセージの送信に失敗: %v", err)
	}
}

func waitForBoardClientCount(t *testing.T, boardID string, want int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for {
		clientsMu.Lock()
		count := len(boardClients[boardID])
		clientsMu.Unlock()
		if count == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("ボード %q の登録クライアント数 = %d, want %d", boardID, count, want)
		}
		<-ticker.C
	}
}

// TestWebSocketConnectDisconnectAndPrivateAuthorization は接続・切断時の登録状態と非公開ボードの無効トークン拒否を確認する。
func TestWebSocketConnectDisconnectAndPrivateAuthorization(t *testing.T) {
	t.Run("接続と切断でクライアント登録が更新される", func(t *testing.T) {
		const boardID = "ws-connect-disconnect"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "公開ボード", Visibility: VisibilityPublic})

		conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("公開ボードへの接続に失敗: %v", err)
		}
		defer conn.Close()
		assertWebSocketRole(t, conn, RoleEditor)
		waitForBoardClientCount(t, boardID, 1)

		if err := conn.Close(); err != nil {
			t.Fatalf("WebSocket切断に失敗: %v", err)
		}
		waitForBoardClientCount(t, boardID, 0)
	})

	t.Run("公開ボードもSessionなしでは接続できない", func(t *testing.T) {
		const boardID = "ws-public-no-session"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "公開", Visibility: VisibilityPublic})

		conn, response, err := dialWebSocketTest(t, server, boardID, "")
		if conn != nil {
			_ = conn.Close()
		}
		if err == nil || response == nil {
			t.Fatalf("Sessionなしの公開接続が拒否されなかった: err=%v response=%v", err, response)
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("Sessionなしの公開接続ステータス = %d, want %d", response.StatusCode, http.StatusUnauthorized)
		}
	})

	t.Run("公開ボードは無効Sessionを拒否する", func(t *testing.T) {
		const boardID = "ws-public-invalid-token"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "公開", Visibility: VisibilityPublic})

		conn, response, err := dialWebSocketTest(t, server, boardID, "invalid-token")
		if conn != nil {
			_ = conn.Close()
		}
		if err == nil || response == nil {
			t.Fatalf("無効Sessionの公開接続が拒否されなかった: err=%v response=%v", err, response)
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("無効Sessionの公開接続ステータス = %d, want %d", response.StatusCode, http.StatusUnauthorized)
		}
	})

	t.Run("GuestIDが空のSessionを拒否する", func(t *testing.T) {
		const (
			boardID = "ws-empty-guest-session"
			token   = "empty-guest-session"
		)
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "公開", Visibility: VisibilityPublic})
		sessionData, err := json.Marshal(Session{BoardID: boardID, Role: RoleEditor})
		if err != nil {
			t.Fatalf("空GuestID SessionのJSON化に失敗: %v", err)
		}
		if err := rdb.Set(ctx, fmt.Sprintf(sessionKey, token), sessionData, time.Hour).Err(); err != nil {
			t.Fatalf("空GuestID Sessionの保存に失敗: %v", err)
		}
		conn, response, err := dialWebSocketTest(t, server, boardID, token)
		if conn != nil {
			_ = conn.Close()
		}
		if err == nil || response == nil || response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("空GuestID Sessionの接続結果 = err %v, response %v", err, response)
		}
		_ = response.Body.Close()
	})

	t.Run("非公開ボードは無効トークンを拒否する", func(t *testing.T) {
		const boardID = "ws-private-invalid-token"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPrivate})

		conn, response, err := dialWebSocketTest(t, server, boardID, "invalid-token")
		if conn != nil {
			_ = conn.Close()
		}
		if err == nil {
			t.Fatal("無効なトークンで非公開ボードへ接続できた")
		}
		if response == nil {
			t.Fatalf("拒否応答が得られなかった: %v", err)
		}
		defer response.Body.Close()
		if response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("無効トークンのHTTPステータス = %d, want %d", response.StatusCode, http.StatusUnauthorized)
		}
		waitForBoardClientCount(t, boardID, 0)
	})
}

// TestWebSocketRejectsMissingAndDeletedBoards は未登録・削除済みボードへの接続拒否とRedis・クライアント状態の不変性を確認する。
func TestWebSocketRejectsMissingAndDeletedBoards(t *testing.T) {
	t.Run("存在しないボード", func(t *testing.T) {
		const boardID = "ws-missing-board"
		server := setupWebSocketIntegration(t)
		before, err := rdb.DBSize(ctx).Result()
		if err != nil {
			t.Fatalf("接続前のRedisキー数取得に失敗: %v", err)
		}

		assertWebSocketBoardRejected(t, server, boardID, before)
	})

	t.Run("削除済みボード", func(t *testing.T) {
		const (
			boardID    = "ws-deleted-board"
			ownerToken = "ws-deleted-owner-token"
		)
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "削除対象", Visibility: VisibilityPublic})
		if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, boardID), `{"type":"draw_step","id":"before-delete"}`).Err(); err != nil {
			t.Fatalf("削除対象ボードの描画履歴保存に失敗: %v", err)
		}
		if err := saveOwnerToken(boardID, ownerToken); err != nil {
			t.Fatalf("削除対象ボードの所有者トークン保存に失敗: %v", err)
		}

		req := httptest.NewRequest(http.MethodPost, "/api/boards/delete",
			strings.NewReader(`{"boardId":"ws-deleted-board","owner_token":"ws-deleted-owner-token"}`))
		rec := httptest.NewRecorder()
		handleDeleteBoard(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("削除ステータス = %d, want %d: %s", rec.Code, http.StatusOK, rec.Body.String())
		}

		before, err := rdb.DBSize(ctx).Result()
		if err != nil {
			t.Fatalf("削除後のRedisキー数取得に失敗: %v", err)
		}
		assertWebSocketBoardRejected(t, server, boardID, before)
	})
}

func assertWebSocketBoardRejected(t *testing.T, server *httptest.Server, boardID string, beforeDBSize int64) {
	t.Helper()

	conn, response, err := dialWebSocketTest(t, server, boardID, "")
	if err == nil {
		if conn == nil {
			t.Errorf("存在しないボードへの接続が成功扱いであったが、接続もnilである")
		} else {
			waitForBoardClientCount(t, boardID, 1)
			t.Errorf("存在しないボードへのWebSocket接続が成功した")
			t.Errorf("拒否対象ボード %q が接続中にboardClientsへ登録された", boardID)
			if closeErr := conn.Close(); closeErr != nil {
				t.Errorf("誤って受理されたWebSocket接続の終了に失敗: %v", closeErr)
			}
			waitForBoardClientCount(t, boardID, 0)
		}
	} else if response == nil {
		t.Errorf("HTTP拒否応答が得られなかった: %v", err)
	} else {
		if response.StatusCode != http.StatusNotFound {
			t.Errorf("存在しないボードへのHTTPステータス = %d, want %d", response.StatusCode, http.StatusNotFound)
		}
		if closeErr := response.Body.Close(); closeErr != nil {
			t.Errorf("HTTP拒否応答のbody終了に失敗: %v", closeErr)
		}
	}

	clientsMu.Lock()
	_, registered := boardClients[boardID]
	clientsMu.Unlock()
	if registered {
		t.Errorf("拒否対象ボード %q がboardClientsに登録された", boardID)
	}
	assertWebSocketBoardNotStored(t, boardID)

	afterDBSize, err := rdb.DBSize(ctx).Result()
	if err != nil {
		t.Fatalf("接続後のRedisキー数取得に失敗: %v", err)
	}
	if afterDBSize != beforeDBSize {
		t.Errorf("拒否対象への接続でRedisキー数が変化: before=%d, after=%d", beforeDBSize, afterDBSize)
	}
}

func assertWebSocketBoardNotStored(t *testing.T, boardID string) {
	t.Helper()
	for _, key := range []string{
		fmt.Sprintf(boardMetaKey, boardID),
		fmt.Sprintf(boardStateKey, boardID),
		fmt.Sprintf(ownerTokenKey, boardID),
	} {
		exists, err := rdb.Exists(ctx, key).Result()
		if err != nil {
			t.Errorf("拒否対象ボードのRedisキー %q の確認に失敗: %v", key, err)
		} else if exists != 0 {
			t.Errorf("拒否対象ボードのRedisキー %q が存在する", key)
		}
	}
	for _, key := range []string{allBoardsKey, boardsIndexKey} {
		member, err := rdb.SIsMember(ctx, key, boardID).Result()
		if err != nil || member {
			t.Errorf("拒否対象ボードが一覧 %q に登録された: member=%t, err=%v", key, member, err)
		}
	}
}

// TestWebSocketBroadcastAndReconnectRestoresHistory は同一ボードへの配信、別ボードへの非配信、再接続時の履歴復元を確認する。
func TestWebSocketBroadcastAndReconnectRestoresHistory(t *testing.T) {
	const boardID = "ws-sync-history"
	server := setupWebSocketIntegration(t)
	seedWebSocketBoard(t, Board{ID: boardID, Title: "同期", Visibility: VisibilityPublic})

	first, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("1つ目のクライアント接続に失敗: %v", err)
	}
	defer first.Close()
	assertWebSocketRole(t, first, RoleEditor)

	second, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("2つ目のクライアント接続に失敗: %v", err)
	}
	defer second.Close()
	assertWebSocketRole(t, second, RoleEditor)

	otherBoard := "ws-sync-other-board"
	seedWebSocketBoard(t, Board{ID: otherBoard, Title: "別ボード", Visibility: VisibilityPublic})
	other, response, err := dialWebSocketAsGuestTest(t, server, otherBoard, "ws-test-guest")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("別ボードのクライアント接続に失敗: %v", err)
	}
	defer other.Close()
	assertWebSocketRole(t, other, RoleEditor)
	waitForBoardClientCount(t, boardID, 2)
	waitForBoardClientCount(t, otherBoard, 1)

	draw := `{"type":"draw_step","id":"sync-shape","x":12}`
	writeWebSocketJSON(t, first, draw)
	for _, conn := range []*websocket.Conn{first, second} {
		message := readWebSocketJSON(t, conn)
		if message["type"] != "draw_step" || message["id"] != "sync-shape" || message["boardId"] != boardID {
			t.Fatalf("描画同期メッセージ = %v", message)
		}
	}
	if err := other.SetReadDeadline(time.Now().Add(200 * time.Millisecond)); err != nil {
		t.Fatalf("別ボードへの配信確認用期限の設定に失敗: %v", err)
	}
	_, message, err := other.ReadMessage()
	if err == nil {
		t.Fatalf("別ボードへ描画メッセージが配信された: %s", message)
	}
	if netErr, ok := err.(interface{ Timeout() bool }); !ok || !netErr.Timeout() {
		t.Fatalf("別ボードの受信が期限切れ以外で失敗: %v", err)
	}

	if err := first.Close(); err != nil {
		t.Fatalf("1つ目のクライアント切断に失敗: %v", err)
	}
	waitForBoardClientCount(t, boardID, 1)

	reconnected, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("再接続に失敗: %v", err)
	}
	defer reconnected.Close()
	history := readWebSocketJSON(t, reconnected)
	if history["type"] != "draw_step" || history["id"] != "sync-shape" {
		t.Fatalf("再接続時の履歴 = %v", history)
	}
	assertWebSocketRole(t, reconnected, RoleEditor)
	waitForBoardClientCount(t, boardID, 2)

	writeWebSocketJSON(t, reconnected, `{"type":"undo","id":"client-chosen-id"}`)
	for _, conn := range []*websocket.Conn{second, reconnected} {
		undo := readWebSocketJSON(t, conn)
		if undo["type"] != "undo" || undo["id"] != "sync-shape" || undo["undoOwner"] != "ws-test-guest" {
			t.Fatalf("再接続SessionからのUndo結果 = %v", undo)
		}
	}
}

// TestWebSocketInitialSyncDoesNotDropConcurrentOperation は履歴取得直後に
// 別ユーザーの操作が入る競合を固定タイミングで作り、履歴・Pub/Sub間の
// 取りこぼしと二重配信が発生しないことを確認する。
func TestWebSocketInitialSyncDoesNotDropConcurrentOperation(t *testing.T) {
	const boardID = "ws-initial-sync-race"
	server := setupWebSocketIntegration(t)
	seedWebSocketBoard(t, Board{ID: boardID, Title: "初期同期競合", Visibility: VisibilityPublic})
	historyPayload := fmt.Sprintf(`{"type":"draw_step","id":"before-sync","boardId":%q}`, boardID)
	if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, boardID), historyPayload).Err(); err != nil {
		t.Fatalf("初期履歴の保存に失敗: %v", err)
	}

	snapshotReady := make(chan struct{})
	releaseSync := make(chan struct{})
	var releaseOnce sync.Once
	initialSyncSnapshotHook = func() {
		close(snapshotReady)
		<-releaseSync
	}
	defer func() {
		initialSyncSnapshotHook = nil
		releaseOnce.Do(func() { close(releaseSync) })
	}()

	type dialResult struct {
		conn     *websocket.Conn
		response *http.Response
		err      error
	}
	token, err := createSession(boardID, RoleEditor, "sync-race-guest")
	if err != nil {
		t.Fatalf("競合テスト用Sessionの作成に失敗: %v", err)
	}
	resultCh := make(chan dialResult, 1)
	go func() {
		target, parseErr := url.Parse(server.URL)
		if parseErr != nil {
			resultCh <- dialResult{err: parseErr}
			return
		}
		target.Scheme = "ws"
		target.Path = "/ws"
		query := target.Query()
		query.Set("boardId", boardID)
		query.Set("accessToken", token)
		target.RawQuery = query.Encode()
		headers := http.Header{}
		headers.Set("Origin", wsTestOrigin)
		conn, response, err := websocket.DefaultDialer.Dial(target.String(), headers)
		resultCh <- dialResult{conn: conn, response: response, err: err}
	}()

	select {
	case <-snapshotReady:
	case <-time.After(5 * time.Second):
		t.Fatal("初期履歴取得の競合タイミングに到達しなかった")
	}
	duringSync := fmt.Sprintf(`{"type":"draw_step","id":"during-sync","boardId":%q,"x0":1,"y0":2,"x1":3,"y1":4}`, boardID)
	if updated, _ := updateBoardState(boardID, "other-guest", []byte(duringSync)); !updated {
		t.Fatal("同期中の描画操作をRedisへ保存できなかった")
	}
	// 履歴を作成した元のPub/Sub配信が遅れて届くケースを再現する。
	if err := rdb.Publish(ctx, channelName, historyPayload).Err(); err != nil {
		t.Fatalf("履歴操作の遅延Pub/Sub配信に失敗: %v", err)
	}

	releaseOnce.Do(func() { close(releaseSync) })
	result := <-resultCh
	if result.err != nil {
		if result.response != nil && result.response.Body != nil {
			_ = result.response.Body.Close()
		}
		t.Fatalf("競合テスト用WebSocket接続に失敗: %v", result.err)
	}
	defer result.conn.Close()

	seenBefore := 0
	seenDuring := 0
	beforeIndex := -1
	duringIndex := -1
	roleIndex := -1
	syncCompleteIndex := -1
	messageIndex := 0
	for syncCompleteIndex < 0 {
		message := readWebSocketJSON(t, result.conn)
		switch message["type"] {
		case "draw_step":
			messageIndex++
			switch message["id"] {
			case "before-sync":
				seenBefore++
				beforeIndex = messageIndex
			case "during-sync":
				seenDuring++
				duringIndex = messageIndex
			}
		case "role":
			roleIndex = messageIndex
			messageIndex++
		case "sync_complete":
			syncCompleteIndex = messageIndex
		}
	}

	if seenBefore != 1 {
		t.Fatalf("初期履歴の受信回数 = %d, want 1", seenBefore)
	}
	if seenDuring != 1 {
		t.Fatalf("同期中操作の受信回数 = %d, want 1", seenDuring)
	}
	if beforeIndex < 0 || duringIndex < 0 || roleIndex < duringIndex || syncCompleteIndex <= roleIndex {
		t.Fatalf("初期同期メッセージの順序が不正: before=%d during=%d role=%d sync_complete=%d", beforeIndex, duringIndex, roleIndex, syncCompleteIndex)
	}
	if states, err := rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result(); err != nil {
		t.Fatalf("同期後の履歴取得に失敗: %v", err)
	} else if count := countMessagesWithID(states, "during-sync"); count != 1 {
		t.Fatalf("同期中操作のRedis保存回数 = %d, want 1", count)
	}
}

func countMessagesWithID(messages []string, id string) int {
	count := 0
	for _, message := range messages {
		var data map[string]interface{}
		if json.Unmarshal([]byte(message), &data) == nil && data["id"] == id {
			count++
		}
	}
	return count
}

// TestWebSocketUndoIsGuestScopedAndUsesServerOperationID はSessionのGuestID、操作ID衝突、複数接続間の履歴共有を確認する。
func TestWebSocketUndoIsGuestScopedAndUsesServerOperationID(t *testing.T) {
	const boardID = "ws-guest-undo"
	server := setupWebSocketIntegration(t)
	seedWebSocketBoard(t, Board{ID: boardID, Title: "Undo", Visibility: VisibilityPublic})

	tokens := make([]string, 0, 3)
	for _, guestID := range []string{"guest-a", "guest-b", "guest-a"} {
		token, err := createSession(boardID, RoleEditor, guestID)
		if err != nil {
			t.Fatalf("Guest %sのSession作成に失敗: %v", guestID, err)
		}
		tokens = append(tokens, token)
	}
	clients := make([]*websocket.Conn, 0, len(tokens))
	for _, token := range tokens {
		conn, response, err := dialWebSocketTest(t, server, boardID, token)
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("Undo用WebSocket接続に失敗: %v", err)
		}
		clients = append(clients, conn)
		t.Cleanup(func() { _ = conn.Close() })
		assertWebSocketRole(t, conn, RoleEditor)
	}
	waitForBoardClientCount(t, boardID, len(clients))

	writeWebSocketJSON(t, clients[0], `{"type":"draw_step","id":"collision","undoOwner":"guest-b","x0":0,"y0":0,"x1":1,"y1":1}`)
	for _, conn := range clients {
		draw := readWebSocketJSON(t, conn)
		if draw["type"] != "draw_step" || draw["id"] != "collision" || draw["undoOwner"] != "guest-a" {
			t.Fatalf("Guest Aの描画配信 = %v", draw)
		}
	}
	writeWebSocketJSON(t, clients[1], `{"type":"draw_step","id":"collision","x0":2,"y0":2,"x1":3,"y1":3}`)
	for _, conn := range clients {
		draw := readWebSocketJSON(t, conn)
		if draw["type"] != "draw_step" || draw["id"] != "collision" || draw["undoOwner"] != "guest-b" {
			t.Fatalf("Guest Bの衝突ID描画配信 = %v", draw)
		}
	}

	writeWebSocketJSON(t, clients[2], `{"type":"undo","id":"guest-b-target"}`)
	for _, conn := range clients {
		undo := readWebSocketJSON(t, conn)
		if undo["type"] != "undo" || undo["id"] != "collision" || undo["undoOwner"] != "guest-a" {
			t.Fatalf("Guest Aのサーバー決定Undo結果 = %v", undo)
		}
	}
	states, err := rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
	if err != nil {
		t.Fatalf("Guest AのUndo後状態取得に失敗: %v", err)
	}
	if len(states) != 1 {
		t.Fatalf("Guest AのUndoでGuest Bの操作も削除された: %q", states)
	}
	var remaining map[string]interface{}
	if err := json.Unmarshal([]byte(states[0]), &remaining); err != nil {
		t.Fatalf("残存状態の解析に失敗: %v", err)
	}
	if remaining["undoOwner"] != "guest-b" || remaining["id"] != "collision" {
		t.Fatalf("Guest AのUndo後の残存操作 = %v", remaining)
	}

	writeWebSocketJSON(t, clients[1], `{"type":"undo","id":"guest-a-target"}`)
	for _, conn := range clients {
		undo := readWebSocketJSON(t, conn)
		if undo["type"] != "undo" || undo["id"] != "collision" || undo["undoOwner"] != "guest-b" {
			t.Fatalf("Guest BのUndo結果 = %v", undo)
		}
	}
	states, err = rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
	if err != nil || len(states) != 0 {
		t.Fatalf("Guest BのUndo後の状態 = %q, err=%v", states, err)
	}

	for _, draw := range []string{
		`{"type":"draw_step","id":"guest-a-first","undoId":"same-undo-id","x0":0,"y0":0,"x1":1,"y1":1}`,
		`{"type":"draw_step","id":"guest-a-second","undoId":"same-undo-id","x0":2,"y0":2,"x1":2,"y1":2}`,
	} {
		writeWebSocketJSON(t, clients[2], draw)
		for _, conn := range clients {
			message := readWebSocketJSON(t, conn)
			if message["type"] != "draw_step" || message["undoId"] != "same-undo-id" {
				t.Fatalf("Guest AのundoId衝突描画配信 = %v", message)
			}
		}
	}
	writeWebSocketJSON(t, clients[0], `{"type":"undo"}`)
	for _, conn := range clients {
		undo := readWebSocketJSON(t, conn)
		if undo["type"] != "undo" || undo["id"] != "guest-a-second" ||
			undo["undoId"] != "same-undo-id" || undo["undoOwner"] != "guest-a" {
			t.Fatalf("Guest Aの衝突後Undo通知 = %v", undo)
		}
	}
	states, err = rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
	if err != nil || len(states) != 1 {
		t.Fatalf("Guest AのUndo後に別操作が残らない: states=%q, err=%v", states, err)
	}
	var remainingSameGuest struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(states[0]), &remainingSameGuest); err != nil || remainingSameGuest.ID != "guest-a-first" {
		t.Fatalf("Guest AのUndo後に残る操作 = %+v, err=%v", remainingSameGuest, err)
	}
	writeWebSocketJSON(t, clients[0], `{"type":"undo"}`)
	for _, conn := range clients {
		undo := readWebSocketJSON(t, conn)
		if undo["type"] != "undo" || undo["id"] != "guest-a-first" ||
			undo["undoId"] != "same-undo-id" || undo["undoOwner"] != "guest-a" {
			t.Fatalf("Guest Aの2回目Undo通知 = %v", undo)
		}
	}
	if states, err = rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result(); err != nil || len(states) != 0 {
		t.Fatalf("Guest AのUndo通知後のRedis状態 = %q, err=%v", states, err)
	}
}

// TestWebSocketViewerCannotChangeOrBroadcastState はViewerの描画系操作が履歴を変えず、他クライアントにも届かないことを確認する。
func TestWebSocketViewerCannotChangeOrBroadcastState(t *testing.T) {
	const boardID = "ws-viewer-restricted"
	server := setupWebSocketIntegration(t)
	seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPrivate})
	if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, boardID), `{"type":"draw_step","id":"existing"}`).Err(); err != nil {
		t.Fatalf("既存履歴の保存に失敗: %v", err)
	}
	token, err := createSession(boardID, RoleViewer, "viewer")
	if err != nil {
		t.Fatalf("Viewerセッションの作成に失敗: %v", err)
	}
	editorToken, err := createSession(boardID, RoleEditor, "editor")
	if err != nil {
		t.Fatalf("Editorセッションの作成に失敗: %v", err)
	}

	viewer, response, err := dialWebSocketTest(t, server, boardID, token)
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("Viewer接続に失敗: %v", err)
	}
	defer viewer.Close()
	if history := readWebSocketJSON(t, viewer); history["id"] != "existing" {
		t.Fatalf("Viewerへの初期履歴 = %v", history)
	}
	assertWebSocketRole(t, viewer, RoleViewer)

	editor, response, err := dialWebSocketTest(t, server, boardID, editorToken)
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("同一ボードEditor接続に失敗: %v", err)
	}
	defer editor.Close()
	if history := readWebSocketJSON(t, editor); history["id"] != "existing" {
		t.Fatalf("Editorへの初期履歴 = %v", history)
	}
	assertWebSocketRole(t, editor, RoleEditor)
	waitForBoardClientCount(t, boardID, 2)

	for _, message := range []string{
		`{"type":"draw_step","id":"blocked-draw"}`,
		`{"type":"text","id":"blocked-text","value":"blocked"}`,
		`{"type":"clear"}`,
		`{"type":"undo","id":"existing"}`,
	} {
		writeWebSocketJSON(t, viewer, message)
	}

	if err := editor.SetReadDeadline(time.Now().Add(200 * time.Millisecond)); err != nil {
		t.Fatalf("配信確認用期限の設定に失敗: %v", err)
	}
	_, message, err := editor.ReadMessage()
	if err == nil {
		t.Fatalf("Viewerからの操作がEditorへ配信された: %s", message)
	}
	if netErr, ok := err.(interface{ Timeout() bool }); !ok || !netErr.Timeout() {
		t.Fatalf("Editorの受信が期限切れ以外で失敗: %v", err)
	}

	got, err := rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
	if err != nil {
		t.Fatalf("Viewer操作後の履歴取得に失敗: %v", err)
	}
	want := []string{`{"type":"draw_step","id":"existing"}`}
	if len(got) != len(want) || got[0] != want[0] {
		t.Fatalf("Viewer操作後の履歴 = %q, want %q", got, want)
	}
}

// TestWebSocketConcurrentClientWrites は複数クライアントからの並行送信を全件受信できることを確認する。
func TestWebSocketConcurrentClientWrites(t *testing.T) {
	const (
		boardID     = "ws-concurrent-writes"
		senderCount = 4
		perSender   = 10
	)
	server := setupWebSocketIntegration(t)
	seedWebSocketBoard(t, Board{ID: boardID, Title: "並行書き込み", Visibility: VisibilityPublic})

	clients := make([]*websocket.Conn, 0, senderCount+1)
	for i := 0; i < senderCount+1; i++ {
		conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("クライアント %d の接続に失敗: %v", i, err)
		}
		clients = append(clients, conn)
		assertWebSocketRole(t, conn, RoleEditor)
	}
	defer func() {
		for _, conn := range clients {
			_ = conn.Close()
		}
	}()
	waitForBoardClientCount(t, boardID, senderCount+1)

	var wg sync.WaitGroup
	errors := make(chan error, senderCount)
	for sender := 0; sender < senderCount; sender++ {
		wg.Add(1)
		go func(sender int) {
			defer wg.Done()
			conn := clients[sender]
			for message := 0; message < perSender; message++ {
				payload := fmt.Sprintf(`{"type":"draw_step","id":"sender-%d-%d"}`, sender, message)
				if err := conn.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
					errors <- err
					return
				}
				if err := conn.WriteMessage(websocket.TextMessage, []byte(payload)); err != nil {
					errors <- err
					return
				}
			}
		}(sender)
	}
	wg.Wait()
	close(errors)
	for err := range errors {
		t.Errorf("並行クライアント書き込みに失敗: %v", err)
	}

	seen := make(map[string]bool, senderCount*perSender)
	for i := 0; i < senderCount*perSender; i++ {
		message := readWebSocketJSON(t, clients[senderCount])
		id, ok := message["id"].(string)
		if !ok {
			t.Fatalf("並行配信メッセージにidがない: %v", message)
		}
		seen[id] = true
	}
	if len(seen) != senderCount*perSender {
		t.Fatalf("並行配信された一意なメッセージ数 = %d, want %d", len(seen), senderCount*perSender)
	}
}

// TestWebSocketServerClientConcurrentWritesAndClose は同一wsClientへの並行書き込みの完全性と書き込み中のclose完了を確認する。
func TestWebSocketServerClientConcurrentWritesAndClose(t *testing.T) {
	const (
		boardID     = "ws-server-client-writes"
		writerCount = 4
		messageEach = 20
	)
	server := setupWebSocketIntegration(t)
	seedWebSocketBoard(t, Board{ID: boardID, Title: "サーバー書き込み", Visibility: VisibilityPublic})

	conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("WebSocketクライアント接続に失敗: %v", err)
	}
	defer conn.Close()
	assertWebSocketRole(t, conn, RoleEditor)
	waitForBoardClientCount(t, boardID, 1)

	clientsMu.Lock()
	var serverClient *wsClient
	for client := range boardClients[boardID] {
		serverClient = client
	}
	clientsMu.Unlock()
	if serverClient == nil {
		t.Fatal("boardClientsからサーバー側wsClientを取得できない")
	}
	if err := serverClient.conn.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatalf("サーバー側WebSocket送信期限の設定に失敗: %v", err)
	}

	var writeWG sync.WaitGroup
	writeErrors := make(chan error, writerCount)
	for writer := 0; writer < writerCount; writer++ {
		writeWG.Add(1)
		go func(writer int) {
			defer writeWG.Done()
			for message := 0; message < messageEach; message++ {
				payload := fmt.Sprintf(`{"type":"draw_step","id":"server-%d-%d"}`, writer, message)
				if err := serverClient.writeMessage(websocket.TextMessage, []byte(payload)); err != nil {
					writeErrors <- err
					return
				}
			}
		}(writer)
	}
	writeWG.Wait()
	close(writeErrors)
	for err := range writeErrors {
		t.Fatalf("同一wsClientからの並行書き込みに失敗: %v", err)
	}

	seen := make(map[string]bool, writerCount*messageEach)
	for i := 0; i < writerCount*messageEach; i++ {
		message := readWebSocketJSON(t, conn)
		if message["type"] != "draw_step" {
			t.Fatalf("同一wsClientから届いたメッセージのtypeが不正: %v", message)
		}
		id, ok := message["id"].(string)
		if !ok {
			t.Fatalf("同一wsClientから届いたメッセージにidがない: %v", message)
		}
		seen[id] = true
	}
	if len(seen) != writerCount*messageEach {
		t.Fatalf("同一wsClientから届いた一意なメッセージ数 = %d, want %d", len(seen), writerCount*messageEach)
	}
	for writer := 0; writer < writerCount; writer++ {
		for message := 0; message < messageEach; message++ {
			id := fmt.Sprintf("server-%d-%d", writer, message)
			if !seen[id] {
				t.Fatalf("同一wsClientからのメッセージ %q が届いていない", id)
			}
		}
	}

	if err := serverClient.conn.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatalf("close競合用の送信期限設定に失敗: %v", err)
	}
	start := make(chan struct{})
	ready := make(chan struct{}, writerCount+1)
	results := make(chan error, writerCount+1)
	var closeWG sync.WaitGroup
	var closeRequested atomic.Bool
	for writer := 0; writer < writerCount; writer++ {
		closeWG.Add(1)
		go func(writer int) {
			defer closeWG.Done()
			ready <- struct{}{}
			<-start
			for message := 0; message < 1000; message++ {
				payload := fmt.Sprintf(`{"type":"draw_step","id":"closing-%d-%d"}`, writer, message)
				if err := serverClient.writeMessage(websocket.TextMessage, []byte(payload)); err != nil {
					if !closeRequested.Load() {
						results <- fmt.Errorf("close開始前の書き込みに失敗: %w", err)
					}
					return
				}
			}
		}(writer)
	}
	closeWG.Add(1)
	go func() {
		defer closeWG.Done()
		ready <- struct{}{}
		<-start
		closeRequested.Store(true)
		results <- serverClient.close()
	}()

	for i := 0; i < writerCount+1; i++ {
		<-ready
	}
	close(start)

	finished := make(chan struct{})
	go func() {
		closeWG.Wait()
		close(finished)
	}()
	select {
	case <-finished:
	case <-time.After(5 * time.Second):
		t.Fatal("wsClientの並行書き込みとcloseが期限内に終了しなかった")
	}
	close(results)
	for err := range results {
		if err != nil {
			t.Errorf("並行close処理に失敗: %v", err)
		}
	}
	waitForBoardClientCount(t, boardID, 0)
}

// TestUpdateBoardStateInvalidMessages は不正JSON・未知の種別でRedis状態が変化しないことを確認する。
func TestUpdateBoardStateInvalidMessages(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID    = "ws-invalid-state-message"
		guestID    = "unit-test-guest"
		generation = "7"
	)
	seedWebSocketBoard(t, Board{ID: boardID, Title: "不正メッセージ", Visibility: VisibilityPublic})

	stateKey := fmt.Sprintf(boardStateKey, boardID)
	if err := rdb.RPush(ctx, stateKey,
		`{"type":"draw_step","id":"existing-1"}`,
		`{"type":"text","id":"existing-2"}`,
	).Err(); err != nil {
		t.Fatalf("テスト用ボード状態の保存に失敗: %v", err)
	}
	generationKey := fmt.Sprintf(boardUndoGenerationKey, boardID)
	if err := rdb.Set(ctx, generationKey, generation, 0).Err(); err != nil {
		t.Fatalf("テスト用Undo世代の保存に失敗: %v", err)
	}
	undoHistoryKey := fmt.Sprintf(boardUndoHistoryKey, boardID, generation)
	if err := rdb.HSet(ctx, undoHistoryKey, guestID, `[{"id":"existing-1","undoId":"existing-1"}]`).Err(); err != nil {
		t.Fatalf("テスト用Undo履歴の保存に失敗: %v", err)
	}
	undoIndexKey := fmt.Sprintf(boardUndoIndexKey, boardID)
	if err := rdb.SAdd(ctx, undoIndexKey, undoHistoryKey).Err(); err != nil {
		t.Fatalf("テスト用Undo履歴インデックスの保存に失敗: %v", err)
	}

	type redisStateSnapshot struct {
		boardState  []string
		generation  string
		undoIndex   []string
		undoHistory map[string]string
	}
	readSnapshot := func() redisStateSnapshot {
		t.Helper()
		boardState, err := rdb.LRange(ctx, stateKey, 0, -1).Result()
		if err != nil {
			t.Fatalf("ボード状態の取得に失敗: %v", err)
		}
		gotGeneration, err := rdb.Get(ctx, generationKey).Result()
		if err != nil {
			t.Fatalf("Undo世代の取得に失敗: %v", err)
		}
		undoIndex, err := rdb.SMembers(ctx, undoIndexKey).Result()
		if err != nil {
			t.Fatalf("Undo履歴インデックスの取得に失敗: %v", err)
		}
		undoHistory, err := rdb.HGetAll(ctx, undoHistoryKey).Result()
		if err != nil {
			t.Fatalf("Undo履歴の取得に失敗: %v", err)
		}
		return redisStateSnapshot{
			boardState:  boardState,
			generation:  gotGeneration,
			undoIndex:   undoIndex,
			undoHistory: undoHistory,
		}
	}
	before := readSnapshot()

	tests := []struct {
		name string
		msg  string
	}{
		{name: "不正なJSON", msg: `{"type":`},
		{name: "未知のtype", msg: `{"type":"unknown"}`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			updateBoardState(boardID, guestID, []byte(tt.msg))

			after := readSnapshot()
			if !reflect.DeepEqual(after, before) {
				t.Errorf("不正メッセージ処理でRedis状態が変化した:\nbefore = %#v\nafter  = %#v", before, after)
			}
		})
	}
}

// TestWebSocketDisconnectDuringBroadcastDoesNotStopDelivery は配信中の切断後も送信と他クライアントへの配信が継続することを確認する。
func TestWebSocketDisconnectDuringBroadcastDoesNotStopDelivery(t *testing.T) {
	const boardID = "ws-disconnect-during-broadcast"
	server := setupWebSocketIntegration(t)
	seedWebSocketBoard(t, Board{ID: boardID, Title: "切断競合", Visibility: VisibilityPublic})

	sender, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("送信クライアント接続に失敗: %v", err)
	}
	defer sender.Close()
	assertWebSocketRole(t, sender, RoleEditor)

	disconnecting, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("切断対象クライアント接続に失敗: %v", err)
	}
	assertWebSocketRole(t, disconnecting, RoleEditor)

	receiver, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		_ = disconnecting.Close()
		t.Fatalf("受信クライアント接続に失敗: %v", err)
	}
	defer receiver.Close()
	assertWebSocketRole(t, receiver, RoleEditor)
	waitForBoardClientCount(t, boardID, 3)

	const messageCount = 100
	writeDone := make(chan error, 1)
	go func() {
		for i := 0; i < messageCount; i++ {
			if err := sender.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
				writeDone <- err
				return
			}
			payload := fmt.Sprintf(`{"type":"draw_step","id":"during-close-%d"}`, i)
			if err := sender.WriteMessage(websocket.TextMessage, []byte(payload)); err != nil {
				writeDone <- err
				return
			}
		}
		writeDone <- nil
	}()

	if err := receiver.SetReadDeadline(time.Now().Add(10 * time.Second)); err != nil {
		t.Fatalf("WebSocket受信期限の設定に失敗: %v", err)
	}
	readMessage := func() map[string]interface{} {
		t.Helper()
		_, payload, err := receiver.ReadMessage()
		if err != nil {
			t.Fatalf("WebSocketメッセージの受信に失敗: %v", err)
		}
		var message map[string]interface{}
		if err := json.Unmarshal(payload, &message); err != nil {
			t.Fatalf("WebSocketメッセージのJSON解析に失敗: %s: %v", payload, err)
		}
		return message
	}
	assertMessage := func(message map[string]interface{}, expectedID string) {
		t.Helper()
		if message["type"] != "draw_step" || message["id"] != expectedID {
			t.Fatalf("受信メッセージ = %v, want type=draw_step id=%q", message, expectedID)
		}
	}

	firstID := "during-close-0"
	assertMessage(readMessage(), firstID)
	if err := disconnecting.Close(); err != nil {
		t.Fatalf("配信中のクライアント切断に失敗: %v", err)
	}
	waitForBoardClientCount(t, boardID, 2)
	for i := 1; i < messageCount; i++ {
		expectedID := fmt.Sprintf("during-close-%d", i)
		assertMessage(readMessage(), expectedID)
	}
	select {
	case err := <-writeDone:
		if err != nil {
			t.Fatalf("切断競合中の送信に失敗: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("切断競合中の100件の送信が期限内に終了しなかった")
	}

	const finalID = "delivery-after-close"
	writeWebSocketJSON(t, sender, fmt.Sprintf(`{"type":"draw_step","id":%q}`, finalID))
	if err := receiver.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatalf("最終メッセージの受信期限設定に失敗: %v", err)
	}
	assertMessage(readMessage(), finalID)
}

func performWebSocketTestBoardDelete(boardID, ownerToken string, admin bool) *httptest.ResponseRecorder {
	path := "/api/boards/delete"
	body := fmt.Sprintf(`{"boardId":%q,"owner_token":%q}`, boardID, ownerToken)
	if admin {
		path = "/api/admin/boards/delete"
		body = fmt.Sprintf(`{"boardId":%q}`, boardID)
	}
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	if admin {
		req.Header.Set("X-Admin-Token", "ws-test-admin-token")
	}
	rec := httptest.NewRecorder()
	if admin {
		handleAdminDeleteBoard(rec, req)
	} else {
		handleDeleteBoard(rec, req)
	}
	return rec
}

func tryWriteWebSocketMessage(conn *websocket.Conn, message string) error {
	if err := conn.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return err
	}
	return conn.WriteMessage(websocket.TextMessage, []byte(message))
}

func waitForWebSocketErrorAckOrClose(t *testing.T, conn *websocket.Conn) bool {
	t.Helper()
	if err := tryWriteWebSocketMessage(conn, "{"); err != nil {
		return true
	}
	if err := conn.SetReadDeadline(time.Now().Add(10 * time.Second)); err != nil {
		t.Fatalf("WebSocket受信期限の設定に失敗: %v", err)
	}
	for {
		_, payload, err := conn.ReadMessage()
		if err != nil {
			if timeoutErr, ok := err.(interface{ Timeout() bool }); ok && timeoutErr.Timeout() {
				t.Fatalf("不正メッセージへの応答または切断を確認できなかった: %v", err)
			}
			return true
		}
		var response struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(payload, &response); err != nil {
			t.Fatalf("WebSocket応答のJSON解析に失敗: %s: %v", payload, err)
		}
		if response.Type == "error" {
			return false
		}
	}
}

func assertWebSocketNoMessageUntilDeadline(t *testing.T, conn *websocket.Conn, boardID string) {
	t.Helper()
	deadline := time.Now().Add(500 * time.Millisecond)
	if err := conn.SetReadDeadline(deadline); err != nil {
		t.Fatalf("WebSocket非配信確認用期限の設定に失敗: %v", err)
	}
	for {
		_, payload, err := conn.ReadMessage()
		if err != nil {
			return
		}
		t.Errorf("削除済みボード %q からメッセージが配信された: %s", boardID, payload)
	}
}

func assertBoardStateKeyAbsent(t *testing.T, boardID string) {
	t.Helper()
	key := fmt.Sprintf(boardStateKey, boardID)
	exists, err := rdb.Exists(ctx, key).Result()
	if err != nil {
		t.Errorf("削除後の履歴キー %q の確認に失敗: %v", key, err)
	} else if exists != 0 {
		t.Errorf("削除済みボードの履歴キー %q が作成された", key)
	}
}

// TestWebSocketDrawsAfterBoardDeletionAreIgnored は作成者・管理者削除後の描画とテキストが保存・配信されないことを確認する。
func TestWebSocketDrawsAfterBoardDeletionAreIgnored(t *testing.T) {
	for _, testCase := range []struct {
		name  string
		admin bool
	}{
		{name: "作成者削除"},
		{name: "管理者削除", admin: true},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			const ownerToken = "ws-delete-owner-token"
			boardID := "ws-active-delete-" + testCase.name
			server := setupWebSocketIntegration(t)
			seedWebSocketBoard(t, Board{ID: boardID, Title: "接続中削除", Visibility: VisibilityPublic})
			if err := saveOwnerToken(boardID, ownerToken); err != nil {
				t.Fatalf("作成者トークンの保存に失敗: %v", err)
			}
			if testCase.admin {
				t.Setenv("ADMIN_TOKEN", "ws-test-admin-token")
			}

			clients := make([]*websocket.Conn, 0, 2)
			for i := 0; i < 2; i++ {
				conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
				if err != nil {
					if response != nil && response.Body != nil {
						_ = response.Body.Close()
					}
					t.Fatalf("クライアント%dの接続に失敗: %v", i+1, err)
				}
				clients = append(clients, conn)
				t.Cleanup(func() { _ = conn.Close() })
				assertWebSocketRole(t, conn, RoleEditor)
			}
			waitForBoardClientCount(t, boardID, 2)

			rec := performWebSocketTestBoardDelete(boardID, ownerToken, testCase.admin)
			if rec.Code != http.StatusOK {
				t.Fatalf("ボード削除ステータス = %d, want %d: %s", rec.Code, http.StatusOK, rec.Body.String())
			}

			for _, message := range []string{
				`{"type":"draw_step","id":"after-delete-draw"}`,
				`{"type":"text","id":"after-delete-text","text":"after delete"}`,
			} {
				_ = tryWriteWebSocketMessage(clients[0], message)
			}
			waitForWebSocketErrorAckOrClose(t, clients[0])
			assertWebSocketNoMessageUntilDeadline(t, clients[1], boardID)
			assertBoardStateKeyAbsent(t, boardID)

			for _, conn := range clients {
				_ = conn.Close()
			}
			waitForBoardClientCount(t, boardID, 0)
		})
	}
}

// TestWebSocketDrawingConcurrentWithBoardDeletionLeavesNoHistory は描画送信中に作成者削除を繰り返し、完了後に履歴が残らないことを確認する。
func TestWebSocketDrawingConcurrentWithBoardDeletionLeavesNoHistory(t *testing.T) {
	const (
		iterations  = 5
		maxMessages = 2000
		ownerToken  = "ws-concurrent-delete-owner"
		deleteWait  = 10 * time.Second
		writerWait  = 10 * time.Second
	)
	server := setupWebSocketIntegration(t)

	for iteration := 0; iteration < iterations; iteration++ {
		boardID := fmt.Sprintf("ws-concurrent-delete-%d", iteration)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "削除と描画の競合", Visibility: VisibilityPublic})
		if err := saveOwnerToken(boardID, ownerToken); err != nil {
			t.Fatalf("反復%dの作成者トークン保存に失敗: %v", iteration, err)
		}
		conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("反復%dのWebSocket接続に失敗: %v", iteration, err)
		}
		t.Cleanup(func() { _ = conn.Close() })
		assertWebSocketRole(t, conn, RoleEditor)
		waitForBoardClientCount(t, boardID, 1)

		start := make(chan struct{})
		writerStarted := make(chan struct{})
		deleteStarted := make(chan struct{})
		deleteDone := make(chan struct{})
		deleteResponse := make(chan *httptest.ResponseRecorder, 1)
		writerDone := make(chan error, 1)

		go func() {
			<-start
			close(writerStarted)
			for messageIndex := 0; messageIndex < maxMessages; messageIndex++ {
				select {
				case <-deleteDone:
					writerDone <- nil
					return
				default:
				}
				payload := fmt.Sprintf(`{"type":"draw_step","id":"race-%d-%d"}`, iteration, messageIndex)
				if err := tryWriteWebSocketMessage(conn, payload); err != nil {
					select {
					case <-deleteStarted:
						writerDone <- nil
					default:
						writerDone <- fmt.Errorf("削除開始前の描画送信に失敗: %w", err)
					}
					return
				}
			}
			writerDone <- nil
		}()

		go func() {
			<-start
			<-writerStarted
			close(deleteStarted)
			deleteResponse <- performWebSocketTestBoardDelete(boardID, ownerToken, false)
			close(deleteDone)
		}()
		close(start)

		var deleteRec *httptest.ResponseRecorder
		select {
		case deleteRec = <-deleteResponse:
		case <-time.After(deleteWait):
			t.Fatalf("反復%dの削除が期限内に完了しなかった", iteration)
		}
		if deleteRec.Code != http.StatusOK {
			t.Fatalf("反復%dの削除ステータス = %d, want %d: %s", iteration, deleteRec.Code, http.StatusOK, deleteRec.Body.String())
		}
		select {
		case err := <-writerDone:
			if err != nil {
				t.Fatalf("反復%dの並行描画送信に失敗: %v", iteration, err)
			}
		case <-time.After(writerWait):
			t.Fatalf("反復%dの描画goroutineが期限内に終了しなかった", iteration)
		}

		if waitForWebSocketErrorAckOrClose(t, conn) {
			waitForBoardClientCount(t, boardID, 0)
		}
		assertBoardStateKeyAbsent(t, boardID)
		_ = conn.Close()
		waitForBoardClientCount(t, boardID, 0)
	}
}

// TestWebSocketClientsCloseAfterBoardDeletion は作成者・管理者の削除通知で接続中クライアントが切断・登録解除されることを確認する。
func TestWebSocketClientsCloseAfterBoardDeletion(t *testing.T) {
	for _, testCase := range []struct {
		name  string
		admin bool
	}{
		{name: "作成者削除"},
		{name: "管理者削除", admin: true},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			const ownerToken = "ws-close-owner-token"
			boardID := "ws-close-after-delete-" + testCase.name
			server := setupWebSocketIntegration(t)
			seedWebSocketBoard(t, Board{ID: boardID, Title: "切断確認", Visibility: VisibilityPublic})
			if err := saveOwnerToken(boardID, ownerToken); err != nil {
				t.Fatalf("作成者トークンの保存に失敗: %v", err)
			}
			if testCase.admin {
				t.Setenv("ADMIN_TOKEN", "ws-test-admin-token")
			}

			clients := make([]*websocket.Conn, 0, 2)
			for i := 0; i < 2; i++ {
				conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ws-test-guest")
				if err != nil {
					if response != nil && response.Body != nil {
						_ = response.Body.Close()
					}
					t.Fatalf("クライアント%dの接続に失敗: %v", i+1, err)
				}
				clients = append(clients, conn)
				t.Cleanup(func() { _ = conn.Close() })
				assertWebSocketRole(t, conn, RoleEditor)
			}
			waitForBoardClientCount(t, boardID, 2)

			rec := performWebSocketTestBoardDelete(boardID, ownerToken, testCase.admin)
			if rec.Code != http.StatusOK {
				t.Fatalf("削除ステータス = %d, want %d: %s", rec.Code, http.StatusOK, rec.Body.String())
			}

			for _, conn := range clients {
				if err := conn.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
					t.Fatalf("切断確認用の受信期限設定に失敗: %v", err)
				}
				if _, _, err := conn.ReadMessage(); err == nil {
					t.Fatal("ボード削除後もWebSocket接続が開いたままである")
				} else if timeoutErr, ok := err.(interface{ Timeout() bool }); ok && timeoutErr.Timeout() {
					t.Fatalf("ボード削除後のWebSocket切断を確認できなかった: %v", err)
				}
			}
			waitForBoardClientCount(t, boardID, 0)
		})
	}
}

// TestWebSocketMessageValidationAndSpoofingRejected はサーバー専用メッセージの偽装・未知のtype・不正JSONの拒否と、許可済みtext/clearの正常動作を確認する。
func TestWebSocketMessageValidationAndSpoofingRejected(t *testing.T) {
	assertNoMessage := func(t *testing.T, conn *websocket.Conn, context string) {
		t.Helper()
		if err := conn.SetReadDeadline(time.Now().Add(200 * time.Millisecond)); err != nil {
			t.Fatalf("%sの非配信確認用期限設定に失敗: %v", context, err)
		}
		_, message, err := conn.ReadMessage()
		if err == nil {
			t.Fatalf("%sで受信側にメッセージが配信された: %s", context, message)
		}
		if netErr, ok := err.(interface{ Timeout() bool }); !ok || !netErr.Timeout() {
			t.Fatalf("%sの受信確認が期限切れ以外で失敗: %v", context, err)
		}
	}

	readBoardStateSlice := func(t *testing.T, boardID string) []string {
		t.Helper()
		got, err := rdb.LRange(ctx, fmt.Sprintf(boardStateKey, boardID), 0, -1).Result()
		if err != nil {
			t.Fatalf("ボード %q の状態取得に失敗: %v", boardID, err)
		}
		return got
	}

	t.Run("サーバー専用メッセージの偽装を拒否する", func(t *testing.T) {
		const boardID = "ws-reject-server-only"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Visibility: VisibilityPrivate})
		if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, boardID), `{"type":"draw_step","id":"existing"}`).Err(); err != nil {
			t.Fatalf("既存履歴の保存に失敗: %v", err)
		}
		before := readBoardStateSlice(t, boardID)

		editorToken, err := createSession(boardID, RoleEditor, "spoof-editor")
		if err != nil {
			t.Fatalf("Editorセッションの作成に失敗: %v", err)
		}
		viewerToken, err := createSession(boardID, RoleViewer, "spoof-viewer")
		if err != nil {
			t.Fatalf("Viewerセッションの作成に失敗: %v", err)
		}

		editor, response, err := dialWebSocketTest(t, server, boardID, editorToken)
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("Editor接続に失敗: %v", err)
		}
		defer editor.Close()
		if history := readWebSocketJSON(t, editor); history["id"] != "existing" {
			t.Fatalf("Editorへの初期履歴 = %v", history)
		}
		assertWebSocketRole(t, editor, RoleEditor)

		viewer, response, err := dialWebSocketTest(t, server, boardID, viewerToken)
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("Viewer接続に失敗: %v", err)
		}
		defer viewer.Close()
		if history := readWebSocketJSON(t, viewer); history["id"] != "existing" {
			t.Fatalf("Viewerへの初期履歴 = %v", history)
		}
		assertWebSocketRole(t, viewer, RoleViewer)
		waitForBoardClientCount(t, boardID, 2)

		for _, message := range []string{
			fmt.Sprintf(`{"type":"role","role":"editor","guestId":"forged-guest","boardId":%q}`, boardID),
			fmt.Sprintf(`{"type":"sync_complete","boardId":%q}`, boardID),
			fmt.Sprintf(`{"type":"__initial_sync_barrier","boardId":%q,"token":"forged-token"}`, boardID),
		} {
			writeWebSocketJSON(t, editor, message)
		}

		assertNoMessage(t, viewer, "サーバー専用メッセージ偽装後のViewer受信")

		// role偽装後もViewerの権限がeditorに変更されていないことを確認する。
		writeWebSocketJSON(t, viewer, `{"type":"draw_step","id":"viewer-after-spoof"}`)
		assertNoMessage(t, editor, "role偽装後のViewer描画操作")

		after := readBoardStateSlice(t, boardID)
		if !reflect.DeepEqual(after, before) {
			t.Fatalf("サーバー専用メッセージ偽装でRedis状態が変化した: before=%q after=%q", before, after)
		}
	})

	t.Run("未知のtypeを拒否する", func(t *testing.T) {
		const boardID = "ws-reject-unknown-type"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "未知メッセージ拒否", Visibility: VisibilityPublic})
		if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, boardID), `{"type":"draw_step","id":"existing"}`).Err(); err != nil {
			t.Fatalf("既存履歴の保存に失敗: %v", err)
		}
		before := readBoardStateSlice(t, boardID)

		sender, response, err := dialWebSocketAsGuestTest(t, server, boardID, "unknown-sender")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("送信クライアント接続に失敗: %v", err)
		}
		defer sender.Close()
		if history := readWebSocketJSON(t, sender); history["id"] != "existing" {
			t.Fatalf("送信クライアントへの初期履歴 = %v", history)
		}
		assertWebSocketRole(t, sender, RoleEditor)

		receiver, response, err := dialWebSocketAsGuestTest(t, server, boardID, "unknown-receiver")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("受信クライアント接続に失敗: %v", err)
		}
		defer receiver.Close()
		if history := readWebSocketJSON(t, receiver); history["id"] != "existing" {
			t.Fatalf("受信クライアントへの初期履歴 = %v", history)
		}
		assertWebSocketRole(t, receiver, RoleEditor)
		waitForBoardClientCount(t, boardID, 2)

		for _, message := range []string{
			`{"type":"unknown","id":"unknown-1"}`,
			`{"type":123,"id":"non-string-type"}`,
			`{}`,
		} {
			writeWebSocketJSON(t, sender, message)
		}

		assertNoMessage(t, receiver, "未知のtype送信後の受信")

		after := readBoardStateSlice(t, boardID)
		if !reflect.DeepEqual(after, before) {
			t.Fatalf("未知のtype送信でRedis状態が変化した: before=%q after=%q", before, after)
		}
	})

	t.Run("不正JSONはエラー通知のみで後続処理に流さない", func(t *testing.T) {
		const boardID = "ws-reject-invalid-json"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "不正JSON拒否", Visibility: VisibilityPublic})
		if err := rdb.RPush(ctx, fmt.Sprintf(boardStateKey, boardID), `{"type":"draw_step","id":"existing"}`).Err(); err != nil {
			t.Fatalf("既存履歴の保存に失敗: %v", err)
		}
		before := readBoardStateSlice(t, boardID)

		sender, response, err := dialWebSocketAsGuestTest(t, server, boardID, "invalid-json-sender")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("送信クライアント接続に失敗: %v", err)
		}
		defer sender.Close()
		if history := readWebSocketJSON(t, sender); history["id"] != "existing" {
			t.Fatalf("送信クライアントへの初期履歴 = %v", history)
		}
		assertWebSocketRole(t, sender, RoleEditor)

		receiver, response, err := dialWebSocketAsGuestTest(t, server, boardID, "invalid-json-receiver")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("受信クライアント接続に失敗: %v", err)
		}
		defer receiver.Close()
		if history := readWebSocketJSON(t, receiver); history["id"] != "existing" {
			t.Fatalf("受信クライアントへの初期履歴 = %v", history)
		}
		assertWebSocketRole(t, receiver, RoleEditor)
		waitForBoardClientCount(t, boardID, 2)

		for _, message := range []string{`{"type":`, `null`} {
			writeWebSocketJSON(t, sender, message)
			errMsg := readWebSocketJSON(t, sender)
			if errMsg["type"] != "error" || errMsg["message"] != "invalid message format" {
				t.Fatalf("不正JSONへのエラー応答 = %v", errMsg)
			}
		}

		assertNoMessage(t, receiver, "不正JSON送信後の受信")

		after := readBoardStateSlice(t, boardID)
		if !reflect.DeepEqual(after, before) {
			t.Fatalf("不正JSON送信でRedis状態が変化した: before=%q after=%q", before, after)
		}
	})

	// draw_step と undo の正常系は TestWebSocketBroadcastAndReconnectRestoresHistory 等で確認済みのため、ここでは text と clear を確認する。
	t.Run("Editorのtextとclearは従来通り保存・配信される", func(t *testing.T) {
		const boardID = "ws-allowed-text-clear"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "正常系textとclear", Visibility: VisibilityPublic})

		sender, response, err := dialWebSocketAsGuestTest(t, server, boardID, "normal-editor-a")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("送信クライアント接続に失敗: %v", err)
		}
		defer sender.Close()
		assertWebSocketRole(t, sender, RoleEditor)

		receiver, response, err := dialWebSocketAsGuestTest(t, server, boardID, "normal-editor-b")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("受信クライアント接続に失敗: %v", err)
		}
		defer receiver.Close()
		assertWebSocketRole(t, receiver, RoleEditor)
		waitForBoardClientCount(t, boardID, 2)

		writeWebSocketJSON(t, sender, `{"type":"text","id":"allowed-text","text":"hello"}`)
		for _, conn := range []*websocket.Conn{sender, receiver} {
			message := readWebSocketJSON(t, conn)
			if message["type"] != "text" || message["id"] != "allowed-text" || message["boardId"] != boardID {
				t.Fatalf("text配信メッセージ = %v", message)
			}
		}
		if states := readBoardStateSlice(t, boardID); len(states) != 1 {
			t.Fatalf("text送信後のRedis状態件数 = %d, want 1: %q", len(states), states)
		}

		writeWebSocketJSON(t, sender, `{"type":"clear"}`)
		for _, conn := range []*websocket.Conn{sender, receiver} {
			message := readWebSocketJSON(t, conn)
			if message["type"] != "clear" || message["boardId"] != boardID {
				t.Fatalf("clear配信メッセージ = %v", message)
			}
		}
		if states := readBoardStateSlice(t, boardID); len(states) != 0 {
			t.Fatalf("clear送信後のRedis状態件数 = %d, want 0: %q", len(states), states)
		}
	})
}

// TestWebSocketPingPongAndReadDeadline はPing/PongによるReadDeadline延長、無応答接続の終了、Pingと通常書き込みの排他制御を確認する。
func TestWebSocketPingPongAndReadDeadline(t *testing.T) {
	restoreTimeouts := func(t *testing.T, readTimeout, writeTimeout, pingInterval time.Duration) {
		t.Helper()
		prevRead, prevWrite, prevPing := wsReadTimeout, wsWriteTimeout, wsPingInterval
		wsReadTimeout = readTimeout
		wsWriteTimeout = writeTimeout
		wsPingInterval = pingInterval
		t.Cleanup(func() {
			wsReadTimeout = prevRead
			wsWriteTimeout = prevWrite
			wsPingInterval = prevPing
		})
	}

	t.Run("Pong受信でReadDeadlineが延長され接続が維持される", func(t *testing.T) {
		const boardID = "ws-pong-keepalive"
		restoreTimeouts(t, 200*time.Millisecond, time.Second, 60*time.Millisecond)
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "Pong維持", Visibility: VisibilityPublic})

		conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "pong-guest")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("WebSocket接続に失敗: %v", err)
		}
		defer conn.Close()
		assertWebSocketRole(t, conn, RoleEditor)
		waitForBoardClientCount(t, boardID, 1)

		var pingCount atomic.Int32
		conn.SetPingHandler(func(appData string) error {
			pingCount.Add(1)
			return conn.WriteControl(websocket.PongMessage, []byte(appData), time.Now().Add(time.Second))
		})

		// ReadMessageを回しながらReadTimeoutより長く待機する。
		readErrCh := make(chan error, 1)
		receivedCh := make(chan map[string]interface{}, 1)
		go func() {
			if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
				readErrCh <- err
				return
			}
			_, payload, err := conn.ReadMessage()
			if err != nil {
				readErrCh <- err
				return
			}
			var msg map[string]interface{}
			if err := json.Unmarshal(payload, &msg); err != nil {
				readErrCh <- err
				return
			}
			receivedCh <- msg
		}()

		time.Sleep(350 * time.Millisecond)
		writeWebSocketJSON(t, conn, `{"type":"draw_step","id":"after-pong"}`)

		select {
		case err := <-readErrCh:
			t.Fatalf("Pong維持中の接続が終了した: %v", err)
		case msg := <-receivedCh:
			if msg["type"] != "draw_step" || msg["id"] != "after-pong" {
				t.Fatalf("Pong維持後の受信メッセージ = %v", msg)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("Pong維持後のメッセージ受信がタイムアウトした")
		}
		if pingCount.Load() == 0 {
			t.Fatal("サーバーからのPingフレームを受信できなかった")
		}
	})

	t.Run("初期同期完了前にPingループが動作しない", func(t *testing.T) {
		const boardID = "ws-no-ping-during-initial-sync"
		restoreTimeouts(t, 200*time.Millisecond, time.Second, 20*time.Millisecond)
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "初期同期中Ping抑止", Visibility: VisibilityPublic})

		snapshotReady := make(chan struct{})
		releaseSync := make(chan struct{})
		var releaseOnce sync.Once
		initialSyncSnapshotHook = func() {
			close(snapshotReady)
			<-releaseSync
		}
		defer func() {
			initialSyncSnapshotHook = nil
			releaseOnce.Do(func() { close(releaseSync) })
		}()

		token, err := createSession(boardID, RoleEditor, "no-ping-sync-guest")
		if err != nil {
			t.Fatalf("Session作成に失敗: %v", err)
		}
		dialResultCh := make(chan struct {
			conn     *websocket.Conn
			response *http.Response
			err      error
		}, 1)
		go func() {
			conn, response, err := dialWebSocketTest(t, server, boardID, token)
			dialResultCh <- struct {
				conn     *websocket.Conn
				response *http.Response
				err      error
			}{conn: conn, response: response, err: err}
		}()

		select {
		case <-snapshotReady:
		case <-time.After(5 * time.Second):
			t.Fatal("初期同期スナップショット位置に到達しなかった")
		}

		// Ping間隔の複数回分を初期同期中に待機してから同期を再開する。
		time.Sleep(100 * time.Millisecond)
		releaseOnce.Do(func() { close(releaseSync) })

		result := <-dialResultCh
		if result.err != nil {
			if result.response != nil && result.response.Body != nil {
				_ = result.response.Body.Close()
			}
			t.Fatalf("初期同期後の接続に失敗: %v", result.err)
		}
		defer result.conn.Close()

		var pingBeforeSyncComplete atomic.Int32
		result.conn.SetPingHandler(func(appData string) error {
			pingBeforeSyncComplete.Add(1)
			return result.conn.WriteControl(websocket.PongMessage, []byte(appData), time.Now().Add(time.Second))
		})
		assertWebSocketRole(t, result.conn, RoleEditor)
		if pingBeforeSyncComplete.Load() != 0 {
			t.Fatalf("初期同期完了前にPingを受信した: count=%d", pingBeforeSyncComplete.Load())
		}
	})

	t.Run("Pongが返らない接続は終了する", func(t *testing.T) {
		const boardID = "ws-pong-timeout"
		restoreTimeouts(t, 180*time.Millisecond, time.Second, 60*time.Millisecond)
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "Pongタイムアウト", Visibility: VisibilityPublic})

		conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "no-pong-guest")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("WebSocket接続に失敗: %v", err)
		}
		defer conn.Close()
		assertWebSocketRole(t, conn, RoleEditor)
		waitForBoardClientCount(t, boardID, 1)

		// Pongを返さないPingHandlerを設定し、ReadMessageで制御フレームのみ消費させる。
		conn.SetPingHandler(func(string) error { return nil })
		done := make(chan struct{})
		go func() {
			defer close(done)
			_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
			for {
				if _, _, err := conn.ReadMessage(); err != nil {
					return
				}
			}
		}()

		waitForBoardClientCount(t, boardID, 0)
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatal("Pong未応答クライアント側Readループが終了しなかった")
		}
	})

	t.Run("Ping送信と通常書き込みが競合せず完了する", func(t *testing.T) {
		const (
			boardID     = "ws-ping-write-race"
			writerCount = 4
			messageEach = 10
		)
		restoreTimeouts(t, time.Second, time.Second, 15*time.Millisecond)
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "Ping競合", Visibility: VisibilityPublic})

		conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "ping-race-guest")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("WebSocket接続に失敗: %v", err)
		}
		defer conn.Close()
		assertWebSocketRole(t, conn, RoleEditor)
		waitForBoardClientCount(t, boardID, 1)

		clientsMu.Lock()
		var serverClient *wsClient
		for c := range boardClients[boardID] {
			serverClient = c
		}
		clientsMu.Unlock()
		if serverClient == nil {
			t.Fatal("サーバー側wsClientを取得できない")
		}

		var wg sync.WaitGroup
		writeErrCh := make(chan error, writerCount)
		for w := 0; w < writerCount; w++ {
			wg.Add(1)
			go func(writer int) {
				defer wg.Done()
				for i := 0; i < messageEach; i++ {
					payload := fmt.Sprintf(`{"type":"draw_step","id":"ping-race-%d-%d"}`, writer, i)
					if err := serverClient.writeMessage(websocket.TextMessage, []byte(payload)); err != nil {
						writeErrCh <- err
						return
					}
				}
			}(w)
		}
		wg.Wait()
		close(writeErrCh)
		for err := range writeErrCh {
			t.Fatalf("Ping稼働中の通常書き込みに失敗: %v", err)
		}

		seen := make(map[string]bool, writerCount*messageEach)
		for i := 0; i < writerCount*messageEach; i++ {
			msg := readWebSocketJSON(t, conn)
			if msg["type"] != "draw_step" {
				t.Fatalf("受信メッセージ種別が不正: %v", msg)
			}
			id, ok := msg["id"].(string)
			if !ok {
				t.Fatalf("受信メッセージにidがない: %v", msg)
			}
			seen[id] = true
		}
		if len(seen) != writerCount*messageEach {
			t.Fatalf("受信件数 = %d, want %d", len(seen), writerCount*messageEach)
		}
	})
}

// TestWebSocketPendingQueueLimitDisconnectsClient は初期同期中のpendingMessages上限超過でクライアントが切断・登録解除され、通常同期完了後はキューが解放されることを確認する。
func TestWebSocketPendingQueueLimitDisconnectsClient(t *testing.T) {
	t.Run("上限超過時に切断・登録解除される", func(t *testing.T) {
		const boardID = "ws-pending-overflow"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "保留上限", Visibility: VisibilityPublic})

		beforeBarrierReady := make(chan struct{})
		releaseSync := make(chan struct{})
		var releaseOnce sync.Once
		initialSyncBeforeBarrierHook = func() {
			close(beforeBarrierReady)
			<-releaseSync
		}
		defer func() {
			initialSyncBeforeBarrierHook = nil
			releaseOnce.Do(func() { close(releaseSync) })
		}()

		token, err := createSession(boardID, RoleEditor, "overflow-guest")
		if err != nil {
			t.Fatalf("Session作成に失敗: %v", err)
		}
		dialDone := make(chan error, 1)
		dialWaited := false
		go func() {
			conn, response, err := dialWebSocketTest(t, server, boardID, token)
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			if conn != nil {
				_ = conn.Close()
			}
			dialDone <- err
		}()
		defer func() {
			releaseOnce.Do(func() { close(releaseSync) })
			if dialWaited {
				return
			}
			select {
			case <-dialDone:
			case <-time.After(5 * time.Second):
				t.Errorf("テスト終了時に接続goroutineが終了しなかった")
			}
		}()

		select {
		case <-beforeBarrierReady:
		case <-time.After(5 * time.Second):
			t.Fatal("初期同期のbarrier送信前フックに到達しなかった")
		}

		// syncMu解放後かつsyncing==trueの状態で1024件目までは格納できることを確認する。
		for i := 0; i < maxPendingMessages; i++ {
			payload := fmt.Sprintf(`{"type":"draw_step","id":"overflow-%d","boardId":%q}`, i, boardID)
			broadcastToLocalClients([]byte(payload))
		}

		clientsMu.Lock()
		var serverClient *wsClient
		for c := range boardClients[boardID] {
			serverClient = c
		}
		clientsMu.Unlock()
		if serverClient == nil {
			t.Fatal("1024件格納後にクライアントが登録されていない")
		}
		serverClient.syncMu.Lock()
		queuedCount := len(serverClient.pendingMessages)
		serverClient.syncMu.Unlock()
		if queuedCount != maxPendingMessages {
			t.Fatalf("上限ちょうどの保留件数 = %d, want %d", queuedCount, maxPendingMessages)
		}

		// 1025件目で上限超過となり切断・登録解除されることを確認する。
		overflowPayload := fmt.Sprintf(`{"type":"draw_step","id":"overflow-%d","boardId":%q}`, maxPendingMessages, boardID)
		broadcastToLocalClients([]byte(overflowPayload))

		waitForBoardClientCount(t, boardID, 0)
		releaseOnce.Do(func() { close(releaseSync) })
		select {
		case <-dialDone:
			dialWaited = true
		case <-time.After(5 * time.Second):
			dialWaited = true
			t.Fatal("上限超過後の接続goroutineが終了しなかった")
		}
	})

	t.Run("通常同期完了後に保留キューが解放される", func(t *testing.T) {
		const boardID = "ws-pending-released"
		server := setupWebSocketIntegration(t)
		seedWebSocketBoard(t, Board{ID: boardID, Title: "キュー解放", Visibility: VisibilityPublic})

		conn, response, err := dialWebSocketAsGuestTest(t, server, boardID, "release-guest")
		if err != nil {
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			t.Fatalf("WebSocket接続に失敗: %v", err)
		}
		defer conn.Close()
		assertWebSocketRole(t, conn, RoleEditor)
		waitForBoardClientCount(t, boardID, 1)

		clientsMu.Lock()
		var serverClient *wsClient
		for c := range boardClients[boardID] {
			serverClient = c
		}
		clientsMu.Unlock()
		if serverClient == nil {
			t.Fatal("サーバー側wsClientを取得できない")
		}

		serverClient.syncMu.Lock()
		pendingLen := len(serverClient.pendingMessages)
		pendingBytes := serverClient.pendingMessagesBytes
		isSyncing := serverClient.syncing
		serverClient.syncMu.Unlock()
		if isSyncing || pendingLen != 0 || pendingBytes != 0 {
			t.Fatalf("同期完了後の状態が不正: syncing=%t pendingLen=%d pendingBytes=%d", isSyncing, pendingLen, pendingBytes)
		}
	})
}
