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
		http.Error(w, "ボードが見つかりません", http.StatusNotFound)
		return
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

	exists, err := boardExists(boardId)
	if err != nil {
		log.Printf("Failed to recheck board %s after WebSocket registration: %v", boardId, err)
		return
	}
	if !exists {
		return
	}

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

		// 状態更新に成功した場合だけ配信する
		if !updateBoardState(boardId, msg) {
			continue
		}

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

func closeBoardClients(boardId string) {
	clientsMu.Lock()
	clients := boardClients[boardId]
	delete(boardClients, boardId)
	clientsMu.Unlock()

	for client := range clients {
		if err := client.close(); err != nil {
			log.Printf("Failed to close client for deleted board %s: %v", boardId, err)
		}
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

const updateBoardStateScript = `
if redis.call('EXISTS', KEYS[1]) == 0 then
	return 0
end

local messageType = ARGV[1]
if messageType == 'draw_step' or messageType == 'text' then
	redis.call('RPUSH', KEYS[2], ARGV[2])
elseif messageType == 'clear' then
	redis.call('DEL', KEYS[2])
elseif messageType == 'undo' then
	local id = ARGV[3]
	local messages = redis.call('LRANGE', KEYS[2], 0, -1)
	for _, message in ipairs(messages) do
		local ok, data = pcall(cjson.decode, message)
		if ok and type(data) == 'table' and type(data.id) == 'string' and data.id == id then
			redis.call('LREM', KEYS[2], 0, message)
		end
	end
end

return 1
`

// updateBoardState はボードの存在を確認し、メッセージ種別に応じて状態ストアを更新する。
func updateBoardState(boardId string, msg []byte) bool {
	var data map[string]interface{}
	if err := json.Unmarshal(msg, &data); err != nil {
		return false
	}
	if data == nil {
		return false
	}

	msgType, _ := data["type"].(string)
	switch msgType {
	case "draw_step", "text":
		return updateBoardStateInRedis(boardId, msgType, msg, "")
	case "undo":
		id, _ := data["id"].(string)
		if id == "" {
			return false
		}
		return removeFromBoardState(boardId, id)
	case "clear":
		return updateBoardStateInRedis(boardId, msgType, msg, "")
	default:
		return true
	}
}

func updateBoardStateInRedis(boardId, msgType string, msg []byte, id string) bool {
	result, err := rdb.Eval(ctx, updateBoardStateScript, []string{
		fmt.Sprintf(boardMetaKey, boardId),
		fmt.Sprintf(boardStateKey, boardId),
	}, msgType, string(msg), id).Int64()
	if err != nil {
		log.Printf("Redis state update error for board %s: %v", boardId, err)
		return false
	}
	if result != 0 && result != 1 {
		log.Printf("Unexpected Redis state update result for board %s: %d", boardId, result)
	}
	return result == 1
}

func removeFromBoardState(boardId, id string) bool {
	return updateBoardStateInRedis(boardId, "undo", nil, id)
}

func boardExists(boardId string) (bool, error) {
	exists, err := rdb.Exists(ctx, fmt.Sprintf(boardMetaKey, boardId)).Result()
	return exists > 0, err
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
	pubsub := rdb.Subscribe(ctx, channelName, boardDeletedChannelName)
	defer pubsub.Close()

	// チャンネルからのメッセージを取得
	ch := pubsub.Channel()

	for msg := range ch {
		if msg.Channel == boardDeletedChannelName {
			if msg.Payload == "" {
				log.Printf("Received board-deleted notification without a board ID")
				continue
			}
			closeBoardClients(msg.Payload)
			continue
		}
		if msg.Channel != channelName {
			continue
		}
		// Redisから受け取ったメッセージを、対応するボードのクライアントに送信
		broadcastToLocalClients([]byte(msg.Payload))
	}
}

func publishBoardDeleted(boardId string) error {
	return rdb.Publish(ctx, boardDeletedChannelName, boardId).Err()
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
