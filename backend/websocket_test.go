package main

import (
	"encoding/json"
	"reflect"
	"testing"
)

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
