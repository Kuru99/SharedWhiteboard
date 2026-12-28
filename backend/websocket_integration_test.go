//go:build integration

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

const wsTestOrigin = "https://kuru99.github.io"

func setupWebSocketIntegration(t *testing.T) *httptest.Server {
	t.Helper()
	setupTestRedis(t)
	startRedisPubSubForTest(t)

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", handleConnections)
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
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
		subscribers, err := rdb.PubSubNumSub(ctx, channelName).Result()
		if err != nil {
			t.Fatalf("Pub/Sub購読数の確認に失敗: %v", err)
		}
		if subscribers[channelName] == 1 {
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

func TestWebSocketConnectDisconnectAndPrivateAuthorization(t *testing.T) {
	t.Run("接続と切断でクライアント登録が更新される", func(t *testing.T) {
		const boardID = "ws-connect-disconnect"
		server := setupWebSocketIntegration(t)

		conn, response, err := dialWebSocketTest(t, server, boardID, "")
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

func TestWebSocketBroadcastAndReconnectRestoresHistory(t *testing.T) {
	const boardID = "ws-sync-history"
	server := setupWebSocketIntegration(t)

	first, response, err := dialWebSocketTest(t, server, boardID, "")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("1つ目のクライアント接続に失敗: %v", err)
	}
	defer first.Close()
	assertWebSocketRole(t, first, RoleEditor)

	second, response, err := dialWebSocketTest(t, server, boardID, "")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("2つ目のクライアント接続に失敗: %v", err)
	}
	defer second.Close()
	assertWebSocketRole(t, second, RoleEditor)

	otherBoard := "ws-sync-other-board"
	other, response, err := dialWebSocketTest(t, server, otherBoard, "")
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

	reconnected, response, err := dialWebSocketTest(t, server, boardID, "")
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
}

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

func TestWebSocketConcurrentClientWrites(t *testing.T) {
	const (
		boardID     = "ws-concurrent-writes"
		senderCount = 4
		perSender   = 10
	)
	server := setupWebSocketIntegration(t)

	clients := make([]*websocket.Conn, 0, senderCount+1)
	for i := 0; i < senderCount+1; i++ {
		conn, response, err := dialWebSocketTest(t, server, boardID, "")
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

func TestWebSocketDisconnectDuringBroadcastDoesNotStopDelivery(t *testing.T) {
	const boardID = "ws-disconnect-during-broadcast"
	server := setupWebSocketIntegration(t)

	sender, response, err := dialWebSocketTest(t, server, boardID, "")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("送信クライアント接続に失敗: %v", err)
	}
	defer sender.Close()
	assertWebSocketRole(t, sender, RoleEditor)

	disconnecting, response, err := dialWebSocketTest(t, server, boardID, "")
	if err != nil {
		if response != nil && response.Body != nil {
			_ = response.Body.Close()
		}
		t.Fatalf("切断対象クライアント接続に失敗: %v", err)
	}
	assertWebSocketRole(t, disconnecting, RoleEditor)

	receiver, response, err := dialWebSocketTest(t, server, boardID, "")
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

	first := readWebSocketJSON(t, receiver)
	if first["type"] != "draw_step" {
		t.Fatalf("切断競合中の初回配信 = %v", first)
	}
	if err := disconnecting.Close(); err != nil {
		t.Fatalf("配信中のクライアント切断に失敗: %v", err)
	}
	waitForBoardClientCount(t, boardID, 2)
	if err := <-writeDone; err != nil {
		t.Fatalf("切断競合中の送信に失敗: %v", err)
	}

	const finalID = "delivery-after-close"
	writeWebSocketJSON(t, sender, fmt.Sprintf(`{"type":"draw_step","id":%q}`, finalID))
	deadline := time.Now().Add(5 * time.Second)
	for {
		message := readWebSocketJSON(t, receiver)
		if message["id"] == finalID {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("切断後に最終メッセージ %q が配信されなかった", finalID)
		}
	}
}
