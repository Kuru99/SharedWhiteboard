package main

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
)

// TestAddBoardIdToMessage はJSONオブジェクトへのboardId追加・上書きと、不正形式の拒否を確認する。
func TestAddBoardIdToMessage(t *testing.T) {
	tests := []struct {
		name    string
		msg     string
		boardId string
		want    map[string]interface{}
		wantErr bool
	}{
		{
			name:    "正常なJSONにboardIdを追加",
			msg:     `{"type":"draw_step","id":"123"}`,
			boardId: "board-001",
			want: map[string]interface{}{
				"type":    "draw_step",
				"id":      "123",
				"boardId": "board-001",
			},
		},
		{
			name:    "既存のboardIdを上書き",
			msg:     `{"type":"draw_step","boardId":"old-board"}`,
			boardId: "new-board",
			want: map[string]interface{}{
				"type":    "draw_step",
				"boardId": "new-board",
			},
		},
		{
			name:    "空のJSONオブジェクト",
			msg:     `{}`,
			boardId: "board-001",
			want: map[string]interface{}{
				"boardId": "board-001",
			},
		},
		{
			name:    "不正なJSON",
			msg:     `{"type":"draw_step"`,
			boardId: "board-001",
			wantErr: true,
		},
		{
			name:    "nullはエラー",
			msg:     `null`,
			boardId: "board-001",
			wantErr: true,
		},
		{
			name:    "配列はエラー",
			msg:     `["draw_step"]`,
			boardId: "board-001",
			wantErr: true,
		},
		{
			name:    "文字列はエラー",
			msg:     `"draw_step"`,
			boardId: "board-001",
			wantErr: true,
		},
		{
			name:    "数値はエラー",
			msg:     `123`,
			boardId: "board-001",
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := addBoardIdToMessage(
				[]byte(tt.msg),
				tt.boardId,
			)

			// エラーの有無を確認
			if (err != nil) != tt.wantErr {
				t.Fatalf("エラー判定が一致しない: got err=%v, wantErr=%v",
					err, tt.wantErr)
			}

			// エラーが期待される場合、ここで終了
			if tt.wantErr {
				return
			}

			// 戻り値をJSONとして解析
			var gotData map[string]interface{}
			if err := json.Unmarshal([]byte(got), &gotData); err != nil {
				t.Fatalf("返されたJSONの解析に失敗: %v", err)
			}

			// 内容が期待値と一致するか確認
			if !reflect.DeepEqual(gotData, tt.want) {
				t.Errorf("結果が一致しない:\ngot  = %#v\nwant = %#v",
					gotData, tt.want)
			}
		})
	}
}

// TestRemoveBoardClient はクライアント削除後の残数と、最後の切断後にボード登録も消えることを確認する。
func TestRemoveBoardClient(t *testing.T) {
	const boardId = "remove-client-test"
	first := &wsClient{}
	second := &wsClient{}

	clientsMu.Lock()
	boardClients[boardId] = map[*wsClient]bool{
		first:  true,
		second: true,
	}
	clientsMu.Unlock()
	t.Cleanup(func() {
		clientsMu.Lock()
		delete(boardClients, boardId)
		clientsMu.Unlock()
	})

	removeBoardClient(boardId, first)

	clientsMu.Lock()
	remaining := len(boardClients[boardId])
	containsFirst := boardClients[boardId][first]
	clientsMu.Unlock()
	if remaining != 1 || containsFirst {
		t.Fatalf("after removing one client: remaining=%d, contains first=%t", remaining, containsFirst)
	}

	removeBoardClient(boardId, second)

	clientsMu.Lock()
	_, exists := boardClients[boardId]
	clientsMu.Unlock()
	if exists {
		t.Fatal("board entry was not removed after its last client disconnected")
	}
}

// TestCanSendMessage はEditor・Viewerごとのメッセージ種別と不正JSONの送信可否を確認する。
func TestCanSendMessage(t *testing.T) {
	tests := []struct {
		name string
		role Role
		msg  string
		want bool
	}{
		{name: "Editorがdraw_stepを送信できる", role: RoleEditor, msg: `{"type":"draw_step"}`, want: true},
		{name: "Editorがtextを送信できる", role: RoleEditor, msg: `{"type":"text"}`, want: true},
		{name: "Editorがclearを送信できる", role: RoleEditor, msg: `{"type":"clear"}`, want: true},
		{name: "Editorがundoを送信できる", role: RoleEditor, msg: `{"type":"undo"}`, want: true},
		{name: "Editorはroleを送信できない", role: RoleEditor, msg: `{"type":"role"}`, want: false},
		{name: "Editorは未知のtypeを送信できない", role: RoleEditor, msg: `{"type":"unknown"}`, want: false},
		{name: "Editorはtypeなしを送信できない", role: RoleEditor, msg: `{}`, want: false},
		{name: "Editorは不正なJSONを送信できない", role: RoleEditor, msg: `{"type":`, want: false},
		{name: "Viewerはdraw_stepを送信できない", role: RoleViewer, msg: `{"type":"draw_step"}`, want: false},
		{name: "Viewerはtextを送信できない", role: RoleViewer, msg: `{"type":"text"}`, want: false},
		{name: "Viewerはclearを送信できない", role: RoleViewer, msg: `{"type":"clear"}`, want: false},
		{name: "Viewerはundoを送信できない", role: RoleViewer, msg: `{"type":"undo"}`, want: false},
		{name: "Viewerはroleを送信できない", role: RoleViewer, msg: `{"type":"role"}`, want: false},
		{name: "Viewerは未知のtypeを送信できない", role: RoleViewer, msg: `{"type":"unknown"}`, want: false},
		{name: "Viewerはtypeなしを送信できない", role: RoleViewer, msg: `{}`, want: false},
		{name: "Viewerは不正なJSONを送信できない", role: RoleViewer, msg: `{"type":`, want: false},
		{name: "Viewerはオブジェクト以外のJSONを送信できない", role: RoleViewer, msg: `null`, want: false},
		{name: "不正なRoleはdraw_stepを送信できない", role: Role("invalid"), msg: `{"type":"draw_step"}`, want: false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := canSendMessage(tt.role, []byte(tt.msg)); got != tt.want {
				t.Errorf("canSendMessage(%q, %s) = %t, want %t", tt.role, tt.msg, got, tt.want)
			}
		})
	}
}

// TestBroadcastToLocalClientsInvalidMessages は不正JSONやオブジェクト以外のPub/Subメッセージを安全に無視することを確認する。
func TestBroadcastToLocalClientsInvalidMessages(t *testing.T) {
	tests := []struct {
		name string
		msg  string
	}{
		{name: "不正なJSON", msg: `{"boardId":`},
		{name: "null", msg: `null`},
		{name: "配列", msg: `[]`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			broadcastToLocalClients([]byte(tt.msg))
		})
	}
}

// TestPendingMessagesQueueLimits は初期同期中のpendingMessagesの件数・バイト数上限と整合性を確認する。
func TestPendingMessagesQueueLimits(t *testing.T) {
	t.Run("件数上限を超えるとエラーを返しキューを変更しない", func(t *testing.T) {
		client := &wsClient{syncing: true}
		payload := []byte(`{"type":"draw_step","id":"q"}`)
		for i := 0; i < maxPendingMessages; i++ {
			if err := client.deliver(payload); err != nil {
				t.Fatalf("上限内のdeliver(%d)に失敗: %v", i, err)
			}
		}
		if len(client.pendingMessages) != maxPendingMessages {
			t.Fatalf("件数 = %d, want %d", len(client.pendingMessages), maxPendingMessages)
		}
		wantBytes := maxPendingMessages * len(payload)
		if client.pendingMessagesBytes != wantBytes {
			t.Fatalf("バイト数 = %d, want %d", client.pendingMessagesBytes, wantBytes)
		}

		err := client.deliver(payload)
		if !errors.Is(err, errPendingQueueLimitExceeded) {
			t.Fatalf("件数上限超過のエラー = %v, want %v", err, errPendingQueueLimitExceeded)
		}
		if len(client.pendingMessages) != maxPendingMessages || client.pendingMessagesBytes != wantBytes {
			t.Fatalf("上限超過後にキューが変化した: count=%d bytes=%d", len(client.pendingMessages), client.pendingMessagesBytes)
		}
	})

	t.Run("バイト数上限を超えるとエラーを返しキューを変更しない", func(t *testing.T) {
		client := &wsClient{syncing: true}
		bigMsg := []byte(strings.Repeat("a", maxPendingMessagesBytes))
		if err := client.deliver(bigMsg); err != nil {
			t.Fatalf("上限ちょうどのdeliverに失敗: %v", err)
		}
		if len(client.pendingMessages) != 1 || client.pendingMessagesBytes != maxPendingMessagesBytes {
			t.Fatalf("上限ちょうど投入後の状態 = count=%d bytes=%d", len(client.pendingMessages), client.pendingMessagesBytes)
		}

		err := client.deliver([]byte("x"))
		if !errors.Is(err, errPendingQueueLimitExceeded) {
			t.Fatalf("バイト数上限超過のエラー = %v, want %v", err, errPendingQueueLimitExceeded)
		}
		if len(client.pendingMessages) != 1 || client.pendingMessagesBytes != maxPendingMessagesBytes {
			t.Fatalf("上限超過後にキューが変化した: count=%d bytes=%d", len(client.pendingMessages), client.pendingMessagesBytes)
		}
	})
}
