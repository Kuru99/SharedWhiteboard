package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sync"

	"github.com/gorilla/websocket"
)

type wsClient struct {
	conn    *websocket.Conn
	writeMu sync.Mutex
}

func (c *wsClient) writeMessage(messageType int, data []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	return c.conn.WriteMessage(messageType, data)
}

func (c *wsClient) close() error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	return c.conn.Close()
}

var (
	// WebSocketの設定
	upgrader = websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool {
			origin := r.Header.Get("Origin")
			return origin == "https://kuru99.github.io"
		},
	}

	// 接続されているクライアントを管理（ボードID -> クライアント接続）
	boardClients = make(map[string]map[*wsClient]bool)
	clientsMu    sync.Mutex
)

func handleConnections(w http.ResponseWriter, r *http.Request) {
	// boardIdをクエリパラメータから取得
	boardId := r.URL.Query().Get("boardId")
	if boardId == "" {
		boardId = "default"
	}
	accessToken := r.URL.Query().Get("accessToken")

	// ボード情報を取得
	board, err := getBoard(boardId)
	if err != nil {
		log.Printf("Failed to get board %s: %v", boardId, err)
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	if board == nil {
		// ボードが存在しない場合はデフォルトとしてpublicで扱う（後方互換）
		board = &Board{ID: boardId, Visibility: VisibilityPublic}
	}

	// 権限チェック
	role, ok := resolveRole(boardId, accessToken, board)
	if !ok {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	// HTTP接続をWebSocketにアップグレード
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("Upgrade error: %v", err)
		return
	}

	client := &wsClient{conn: ws}
	defer client.close()

	// 新クライアントに既存の描画状態を送信
	if err := sendStateToBoardClient(client, boardId); err != nil {
		return
	}

	// 最初にrole情報を送信
	roleMsg, _ := json.Marshal(map[string]string{
		"type": "role",
		"role": string(role),
	})

	if err := client.writeMessage(websocket.TextMessage, roleMsg); err != nil {
		log.Printf("Failed to send role message: %v", err)
		return
	}

	clientsMu.Lock()
	if boardClients[boardId] == nil {
		boardClients[boardId] = make(map[*wsClient]bool)
	}
	boardClients[boardId][client] = true
	clientsMu.Unlock()
	defer removeBoardClient(boardId, client)

	log.Printf("New client connected to board: %s (role: %s)", boardId, role)

	for {
		// クライアントからメッセージを受信
		_, msg, err := ws.ReadMessage()
		if err != nil {
			log.Printf("Client disconnected or error: %v", err)
			break
		}

		// メッセージを検証し、boardIdを追加
		msgWithBoard, err := addBoardIdToMessage(msg, boardId)
		if err != nil {
			log.Printf("Invalid WebSocket message: %v", err)

			// 送信者にエラーを通知
			errorMsg, _ := json.Marshal(map[string]string{
				"type":    "error",
				"message": "invalid message format",
			})

			if writeErr := client.writeMessage(websocket.TextMessage, errorMsg); writeErr != nil {
				log.Printf("Failed to send error message: %v", writeErr)
				break
			}

			// 不正なメッセージは後続処理に流さない
			continue
		}

		if !canSendMessage(role, msg) {
			continue
		}

		// 正常なメッセージだけ状態ストアを更新
		updateBoardState(boardId, msg)

		// Redis Pub/Subで配信
		err = rdb.Publish(ctx, channelName, msgWithBoard).Err()
		if err != nil {
			log.Printf("Redis publish error: %v", err)
		}
	}
}

func canSendMessage(role Role, msg []byte) bool {
	if role == RoleEditor {
		return true
	}

	if role != RoleViewer {
		return true
	}

	var data map[string]interface{}
	if err := json.Unmarshal(msg, &data); err != nil {
		return false
	}
	if data == nil {
		return false
	}

	msgType, _ := data["type"].(string)
	switch msgType {
	case "draw_step", "text", "clear", "undo":
		return false
	default:
		return true
	}
}

func removeBoardClient(boardId string, client *wsClient) {
	clientsMu.Lock()
	defer clientsMu.Unlock()

	clients, exists := boardClients[boardId]
	if !exists {
		return
	}

	delete(clients, client)
	if len(clients) == 0 {
		delete(boardClients, boardId)
	}
}

// sendStateToBoardClient は新たに接続したクライアントに保存済みの状態を全て送信する
func sendStateToBoardClient(client *wsClient, boardId string) error {
	key := fmt.Sprintf(boardStateKey, boardId)
	msgs, err := rdb.LRange(ctx, key, 0, -1).Result()
	if err != nil {
		log.Printf("Redis LRange error: %v", err)
		return nil
	}

	for _, msg := range msgs {
		if err := client.writeMessage(websocket.TextMessage, []byte(msg)); err != nil {
			log.Printf("Error sending state to new client: %v", err)
			return err
		}
	}

	log.Printf(
		"Sent %d historical messages to new client for board %s",
		len(msgs),
		boardId,
	)
	return nil
}

// updateBoardState はメッセージの種類に応じてRedisの状態ストアを更新する
func updateBoardState(boardId string, msg []byte) {
	var data map[string]interface{}
	if err := json.Unmarshal(msg, &data); err != nil {
		return
	}

	msgType, _ := data["type"].(string)
	key := fmt.Sprintf(boardStateKey, boardId)

	switch msgType {
	case "draw_step", "text":
		// 描画・テキストメッセージは履歴に追記する
		if err := rdb.RPush(ctx, key, string(msg)).Err(); err != nil {
			log.Printf("Redis RPush error: %v", err)
		}

	case "undo":
		// 指定IDの全メッセージを履歴から削除する
		id, _ := data["id"].(string)
		if id != "" {
			removeFromBoardState(boardId, id)
		}

	case "clear":
		// 履歴を全消去する
		if err := rdb.Del(ctx, key).Err(); err != nil {
			log.Printf("Redis Del error: %v", err)
		}
	}
}

// removeFromBoardState は指定IDに対応する全メッセージを状態ストアから削除する
func removeFromBoardState(boardId, id string) {
	key := fmt.Sprintf(boardStateKey, boardId)
	msgs, err := rdb.LRange(ctx, key, 0, -1).Result()
	if err != nil {
		log.Printf("Redis LRange error: %v", err)
		return
	}

	// 一旦全削除し、対象ID以外を再登録する
	if err := rdb.Del(ctx, key).Err(); err != nil {
		log.Printf("Redis Del error: %v", err)
		return
	}

	for _, msg := range msgs {
		var data map[string]interface{}

		if err := json.Unmarshal([]byte(msg), &data); err != nil {
			if err := rdb.RPush(ctx, key, msg).Err(); err != nil {
				log.Printf("Redis RPush error: %v", err)
			}
			continue
		}

		if dataId, ok := data["id"].(string); ok && dataId == id {
			continue // このIDは削除対象なのでスキップ
		}

		if err := rdb.RPush(ctx, key, msg).Err(); err != nil {
			log.Printf("Redis RPush error: %v", err)
		}
	}
}

// addBoardIdToMessage はメッセージにboardIdフィールドを追加する
func addBoardIdToMessage(msg []byte, boardId string) (string, error) {
	var data map[string]interface{}

	// JSONとして解析できるか確認
	if err := json.Unmarshal(msg, &data); err != nil {
		return "", fmt.Errorf("invalid JSON: %w", err)
	}

	// JSONオブジェクト以外（nullなど）を拒否
	if data == nil {
		return "", fmt.Errorf("message must be a JSON object")
	}

	// boardIdを追加（既存の場合は上書き）
	data["boardId"] = boardId

	// JSONに変換
	jsonMsg, err := json.Marshal(data)
	if err != nil {
		return "", fmt.Errorf("failed to marshal message: %w", err)
	}

	return string(jsonMsg), nil
}

func handleRedisPubSub() {
	pubsub := rdb.Subscribe(ctx, channelName)
	defer pubsub.Close()

	// チャンネルからのメッセージを取得
	ch := pubsub.Channel()

	for msg := range ch {
		// Redisから受け取ったメッセージを、対応するボードのクライアントに送信
		broadcastToLocalClients([]byte(msg.Payload))
	}
}

func broadcastToLocalClients(msg []byte) {
	// メッセージからboardIdを抽出
	var data map[string]interface{}
	if err := json.Unmarshal(msg, &data); err != nil {
		return
	}

	if data == nil {
		return
	}

	boardId, ok := data["boardId"].(string)
	if !ok {
		boardId = "default"
	}

	clientsMu.Lock()
	clients := make([]*wsClient, 0, len(boardClients[boardId]))
	for client := range boardClients[boardId] {
		clients = append(clients, client)
	}
	clientsMu.Unlock()

	for _, client := range clients {
		if err := client.writeMessage(websocket.TextMessage, msg); err != nil {
			log.Printf("Write error: %v", err)
			removeBoardClient(boardId, client)
			if closeErr := client.close(); closeErr != nil {
				log.Printf("Close error: %v", closeErr)
			}
		}
	}
}
