package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

const (
	initialSyncBarrierType    = "__initial_sync_barrier"
	initialSyncBarrierTimeout = 5 * time.Second

	wsWriteWait  = 10 * time.Second
	wsPongWait   = 60 * time.Second
	wsPingPeriod = (wsPongWait * 9) / 10

	maxPendingMessages      = 1024
	maxPendingMessagesBytes = 4 * 1024 * 1024 // 4 MiB
)

var (
	wsReadTimeout  = wsPongWait
	wsWriteTimeout = wsWriteWait
	wsPingInterval = wsPingPeriod

	errPendingQueueLimitExceeded = errors.New("pending message queue limit exceeded")
)

type wsClient struct {
	conn    *websocket.Conn
	writeMu sync.Mutex

	// syncMu serializes the initial snapshot and Pub/Sub delivery for this
	// client.  A client is registered before its snapshot is read so that an
	// update cannot be lost while it is connecting.
	syncMu               sync.Mutex
	syncing              bool
	pendingMessages      [][]byte
	pendingMessagesBytes int
	initialMessages      map[string]int
	syncToken            string
	syncBarrier          chan struct{}
}

func (c *wsClient) writeMessage(messageType int, data []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	if err := c.conn.SetWriteDeadline(time.Now().Add(wsWriteTimeout)); err != nil {
		return err
	}
	return c.conn.WriteMessage(messageType, data)
}

func (c *wsClient) writePing() error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	return c.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(wsWriteTimeout))
}

func (c *wsClient) startPingLoop(done <-chan struct{}) {
	ticker := time.NewTicker(wsPingInterval)
	defer ticker.Stop()

	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			if err := c.writePing(); err != nil {
				log.Printf("Ping error: %v", err)
				_ = c.close()
				return
			}
		}
	}
}

func (c *wsClient) close() error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	return c.conn.Close()
}

// deliver は同期中のクライアントへの配信を保留し、同期完了後に通常配信へ
// 切り替える。同期中に履歴として既に送ったpayloadがPub/Subで遅れて届く
// ケースは synchronizeWebSocketClient 側で重複排除する。
func (c *wsClient) deliver(msg []byte) error {
	c.syncMu.Lock()
	defer c.syncMu.Unlock()

	if c.syncing {
		if len(c.pendingMessages)+1 > maxPendingMessages || c.pendingMessagesBytes+len(msg) > maxPendingMessagesBytes {
			return fmt.Errorf("%w: count=%d/%d bytes=%d/%d",
				errPendingQueueLimitExceeded,
				len(c.pendingMessages)+1, maxPendingMessages,
				c.pendingMessagesBytes+len(msg), maxPendingMessagesBytes,
			)
		}
		messageCopy := append([]byte(nil), msg...)
		c.pendingMessages = append(c.pendingMessages, messageCopy)
		c.pendingMessagesBytes += len(messageCopy)
		return nil
	}

	return c.writeMessage(websocket.TextMessage, msg)
}

func (c *wsClient) signalSyncBarrier(token string) {
	c.syncMu.Lock()
	defer c.syncMu.Unlock()

	if c.syncing && c.syncToken == token && c.syncBarrier != nil {
		close(c.syncBarrier)
		c.syncBarrier = nil
	}
}

func (c *wsClient) cancelSyncBarrier() {
	c.syncMu.Lock()
	defer c.syncMu.Unlock()

	if c.syncing && c.syncBarrier != nil {
		close(c.syncBarrier)
		c.syncBarrier = nil
	}
}

var (
	// WebSocketの設定
	upgrader = websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool {
			return isAllowedOrigin(r.Header.Get("Origin"))
		},
	}

	// 接続されているクライアントを管理（ボードID -> クライアント接続）
	boardClients = make(map[string]map[*wsClient]bool)
	clientsMu    sync.Mutex

	// initialSyncSnapshotHook は同期競合を決定的に検証するためのテスト用フック。
	// 通常はnilで、ランタイムの通信経路には影響しない。
	initialSyncSnapshotHook func()

	// initialSyncBeforeBarrierHook はsyncMu解放後かつsyncing==trueの状態で
	// 初期同期を一時停止するためのテスト用フック。通常はnil。
	initialSyncBeforeBarrierHook func()
)

func isAllowedOrigin(origin string) bool {
	configuredOrigins := os.Getenv("ALLOWED_ORIGINS")
	if configuredOrigins == "" {
		return origin == "https://kuru99.github.io"
	}

	for _, allowedOrigin := range strings.Split(configuredOrigins, ",") {
		allowedOrigin = strings.TrimSpace(allowedOrigin)
		if allowedOrigin != "*" && origin == allowedOrigin {
			return true
		}
	}
	return false
}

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

	// 公開・非公開を問わず、サーバー側で検証したSessionを使う。
	session, ok := resolveSession(boardId, accessToken, board)
	if !ok {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	role := session.Role

	// HTTP接続をWebSocketにアップグレード
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("Upgrade error: %v", err)
		return
	}

	client := &wsClient{
		conn:            ws,
		syncing:         true,
		initialMessages: make(map[string]int),
	}
	defer client.close()

	// 登録を履歴取得より先に行い、同期中のPub/Sub配信をクライアント単位で
	// 保留する。履歴送信と保留配信を直列化し、同期完了後に通常配信へ移行する。
	clientsMu.Lock()
	if boardClients[boardId] == nil {
		boardClients[boardId] = make(map[*wsClient]bool)
	}
	boardClients[boardId][client] = true
	clientsMu.Unlock()
	defer removeBoardClient(boardId, client)

	if err := synchronizeWebSocketClient(client, boardId, role, session.GuestID); err != nil {
		log.Printf("Failed to synchronize new client for board %s: %v", boardId, err)
		return
	}

	log.Printf("New client connected to board: %s (role: %s)", boardId, role)

	exists, err := boardExists(boardId)
	if err != nil {
		log.Printf("Failed to recheck board %s after WebSocket registration: %v", boardId, err)
		return
	}
	if !exists {
		return
	}

	if err := ws.SetReadDeadline(time.Now().Add(wsReadTimeout)); err != nil {
		log.Printf("Failed to set initial read deadline for board %s: %v", boardId, err)
		return
	}
	ws.SetPongHandler(func(string) error {
		return ws.SetReadDeadline(time.Now().Add(wsReadTimeout))
	})

	pingDone := make(chan struct{})
	pingFinished := make(chan struct{})
	go func() {
		defer close(pingFinished)
		client.startPingLoop(pingDone)
	}()
	defer func() {
		close(pingDone)
		_ = client.close()
		<-pingFinished
	}()

	for {
		// クライアントからメッセージを受信
		_, msg, err := ws.ReadMessage()
		if err != nil {
			log.Printf("Client disconnected or error: %v", err)
			break
		}

		// 1. JSONとして解析できること、2. JSONオブジェクトであることを確認
		var data map[string]interface{}
		if err := json.Unmarshal(msg, &data); err != nil || data == nil {
			log.Printf("Invalid WebSocket message: invalid JSON object")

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

		// 3. メッセージ種別を取得し、4. 許可リストを検証
		messageType, ok := data["type"].(string)
		if !ok || !isAllowedClientMessageType(messageType) {
			continue
		}

		// 5. ロールに基づく権限を検証
		if !canSendMessage(role, msg) {
			continue
		}

		// 6. サーバー側でboardIdを設定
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

		// 7. 状態更新に成功した場合だけ配信する。Undo対象IDはRedis履歴から取得する。
		updated, undoID := updateBoardState(boardId, session.GuestID, []byte(msgWithBoard))
		if !updated {
			continue
		}

		if messageType == "undo" && undoID == "" {
			continue
		}
	}
}

func isAllowedClientMessageType(msgType string) bool {
	switch msgType {
	case "draw_step", "text", "clear", "undo":
		return true
	default:
		return false
	}
}

func canSendMessage(role Role, msg []byte) bool {
	if role != RoleEditor {
		return false
	}

	var data map[string]interface{}
	if err := json.Unmarshal(msg, &data); err != nil {
		return false
	}
	if data == nil {
		return false
	}

	msgType, ok := data["type"].(string)
	if !ok {
		return false
	}

	return isAllowedClientMessageType(msgType)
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
		client.cancelSyncBarrier()
		if err := client.close(); err != nil {
			log.Printf("Failed to close client for deleted board %s: %v", boardId, err)
		}
	}
}

func readBoardState(boardId string) ([]string, error) {
	key := fmt.Sprintf(boardStateKey, boardId)
	msgs, err := rdb.LRange(ctx, key, 0, -1).Result()
	if err != nil {
		log.Printf("Redis LRange error: %v", err)
		return nil, err
	}
	return msgs, nil
}

// sendStateToBoardClient は新たに接続したクライアントに保存済みの状態を全て送信する。
// 同期の競合制御が必要な接続処理では synchronizeWebSocketClient を使用する。
func sendStateToBoardClient(client *wsClient, boardId string) error {
	msgs, err := readBoardState(boardId)
	if err != nil {
		return err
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

// synchronizeWebSocketClient は履歴、同期中に届いたPub/Subメッセージ、role、
// sync_complete の順序を1つのクライアントについて保証する。
//
// boardClientsへの登録後に履歴を読み取り、Redisの処理順を確定するための
// barrierをPub/Subへ送る。barrierより前の更新はすべて保留キューへ入り、
// 履歴に含まれている分だけ重複排除してからroleとsync_completeを送信する。
func synchronizeWebSocketClient(client *wsClient, boardId string, role Role, guestID string) error {
	client.syncMu.Lock()

	msgs, err := readBoardState(boardId)
	if err != nil {
		client.syncMu.Unlock()
		return err
	}
	if hook := initialSyncSnapshotHook; hook != nil {
		hook()
	}
	for _, msg := range msgs {
		client.initialMessages[msg]++
		if err := client.writeMessage(websocket.TextMessage, []byte(msg)); err != nil {
			client.syncMu.Unlock()
			return err
		}
	}

	token := uuid.NewString()
	barrier := make(chan struct{})
	client.syncToken = token
	client.syncBarrier = barrier
	client.syncMu.Unlock()

	if hook := initialSyncBeforeBarrierHook; hook != nil {
		hook()
	}

	barrierMsg, err := json.Marshal(map[string]string{
		"type":    initialSyncBarrierType,
		"boardId": boardId,
		"token":   token,
	})
	if err != nil {
		return err
	}
	if err := rdb.Publish(ctx, channelName, barrierMsg).Err(); err != nil {
		return err
	}

	timer := time.NewTimer(initialSyncBarrierTimeout)
	defer timer.Stop()
	select {
	case <-barrier:
	case <-timer.C:
		return fmt.Errorf("initial sync barrier timed out for board %s", boardId)
	}

	client.syncMu.Lock()
	defer func() {
		client.pendingMessages = nil
		client.pendingMessagesBytes = 0
		client.syncMu.Unlock()
	}()

	for _, msg := range client.pendingMessages {
		if client.initialMessages[string(msg)] > 0 {
			client.initialMessages[string(msg)]--
			continue
		}
		if err := client.writeMessage(websocket.TextMessage, msg); err != nil {
			return err
		}
	}
	client.pendingMessages = nil
	client.pendingMessagesBytes = 0

	roleMsg, err := json.Marshal(map[string]string{
		"type":    "role",
		"role":    string(role),
		"guestId": guestID,
	})
	if err != nil {
		return err
	}
	if err := client.writeMessage(websocket.TextMessage, roleMsg); err != nil {
		return err
	}

	syncCompleteMsg, err := json.Marshal(map[string]string{
		"type":    "sync_complete",
		"boardId": boardId,
	})
	if err != nil {
		return err
	}
	if err := client.writeMessage(websocket.TextMessage, syncCompleteMsg); err != nil {
		return err
	}

	client.initialMessages = nil
	client.syncToken = ""
	client.syncBarrier = nil
	client.syncing = false
	return nil
}

const updateBoardStateScript = `
if redis.call('EXISTS', KEYS[1]) == 0 then
	return 0
end

local messageType = ARGV[1]
if messageType == 'draw_step' or messageType == 'text' then
	local message = cjson.decode(ARGV[2])
	local owner = ARGV[3]
	local id = message.id
	if type(id) ~= 'string' or id == '' then
		return 0
	end
	local operationID = message.undoId
	if type(operationID) ~= 'string' or operationID == '' then
		operationID = id
	end
	message.undoOwner = owner
	message.undoId = operationID

	local generation = redis.call('GET', KEYS[3]) or '0'
	local undoKey = ARGV[6] .. ARGV[4] .. ':' .. generation
	local historyJSON = redis.call('HGET', undoKey, owner)
	local history
	if historyJSON then
		history = cjson.decode(historyJSON)
	else
		local legacyUndoKey = ARGV[6] .. ARGV[4] .. ':' .. generation .. ':' .. owner
		history = redis.call('LRANGE', legacyUndoKey, 0, -1)
		if #history > 0 then
			redis.call('HSET', undoKey, owner, cjson.encode(history))
			redis.call('SADD', KEYS[4], undoKey)
			redis.call('DEL', legacyUndoKey)
			redis.call('SREM', KEYS[4], legacyUndoKey)
		else
			redis.call('SREM', KEYS[4], legacyUndoKey)
		end
	end
	history = history or {}
	local neededLegacy = nil
	local neededLegacyCount = 0
	for _, entry in ipairs(history) do
		if type(entry) == 'string' then
			if not neededLegacy then
				neededLegacy = {}
			end
			if not neededLegacy[entry] then
				neededLegacy[entry] = true
				neededLegacyCount = neededLegacyCount + 1
			end
		end
	end
	if neededLegacyCount > 0 then
		local messages = redis.call('LRANGE', KEYS[2], 0, -1)
		local resolvedLegacy = {}
		local remaining = neededLegacyCount
		for messageIndex = #messages, 1, -1 do
			local ok, existing = pcall(cjson.decode, messages[messageIndex])
			if ok and type(existing) == 'table' and existing.undoOwner == owner and type(existing.id) == 'string' then
				local existingOperationID = existing.undoId
				if type(existingOperationID) ~= 'string' or existingOperationID == '' then
					existingOperationID = existing.id
				end
				if neededLegacy[existingOperationID] and not resolvedLegacy[existingOperationID] then
					resolvedLegacy[existingOperationID] = {id = existing.id, undoId = existingOperationID}
					remaining = remaining - 1
					if remaining == 0 then
						break
					end
				end
			end
		end
		local migratedHistory = {}
		for _, entry in ipairs(history) do
			if type(entry) == 'string' then
				local resolved = resolvedLegacy[entry]
				if resolved then
					table.insert(migratedHistory, resolved)
				end
			else
				table.insert(migratedHistory, entry)
			end
		end
		history = migratedHistory
	end
	local alreadyRegistered = false
	for _, existing in ipairs(history) do
		if type(existing) == 'table' and existing.id == id and existing.undoId == operationID then
			alreadyRegistered = true
			break
		end
	end
	if not alreadyRegistered then
		table.insert(history, {id = id, undoId = operationID})
	end
	if #history > 50 then
		table.remove(history, 1)
	end
	redis.call('HSET', undoKey, owner, cjson.encode(history))
	redis.call('SADD', KEYS[4], undoKey)
	redis.call('RPUSH', KEYS[2], cjson.encode(message))
	redis.call('PUBLISH', ARGV[5], cjson.encode(message))
elseif messageType == 'clear' then
	local message = cjson.decode(ARGV[2])
	for _, indexedKey in ipairs(redis.call('SMEMBERS', KEYS[4])) do
		if redis.call('EXISTS', indexedKey) == 0 then
			redis.call('SREM', KEYS[4], indexedKey)
		elseif redis.call('TTL', indexedKey) == -1 then
			redis.call('EXPIRE', indexedKey, ARGV[7])
		end
	end
	redis.call('DEL', ARGV[8] .. ARGV[4])
	redis.call('DEL', KEYS[2])
	redis.call('INCR', KEYS[3])
	redis.call('PUBLISH', ARGV[5], cjson.encode(message))
end

return 1
`

const undoBoardStateScript = `
if redis.call('EXISTS', KEYS[1]) == 0 then
	return {0, ''}
end

local generation = redis.call('GET', KEYS[3]) or '0'
local guestID = ARGV[1]
local undoKey = ARGV[5] .. ARGV[2] .. ':' .. generation
local historyJSON = redis.call('HGET', undoKey, guestID)
local history
if historyJSON then
	history = cjson.decode(historyJSON)
else
	local legacyUndoKey = ARGV[5] .. ARGV[2] .. ':' .. generation .. ':' .. guestID
	history = redis.call('LRANGE', legacyUndoKey, 0, -1)
	if #history == 0 then
		redis.call('SREM', KEYS[4], legacyUndoKey)
		return {0, ''}
	end
	redis.call('HSET', undoKey, guestID, cjson.encode(history))
	redis.call('SADD', KEYS[4], undoKey)
	redis.call('DEL', legacyUndoKey)
	redis.call('SREM', KEYS[4], legacyUndoKey)
end

local neededLegacyOps = nil
local hasLegacyOps = false
local neededPairs = {}
for _, entry in ipairs(history) do
	if type(entry) == 'string' then
		if not neededLegacyOps then
			neededLegacyOps = {}
		end
		neededLegacyOps[entry] = true
		hasLegacyOps = true
	elseif type(entry) == 'table' and type(entry.id) == 'string' and type(entry.undoId) == 'string' then
		local byID = neededPairs[entry.undoId]
		if not byID then
			byID = {}
			neededPairs[entry.undoId] = byID
		end
		byID[entry.id] = true
	end
end

local messages = redis.call('LRANGE', KEYS[2], 0, -1)
local latestByLegacyOp = {}
local matchingIndices = {}
for messageIndex, raw in ipairs(messages) do
	local ok, data = pcall(cjson.decode, raw)
	if ok and type(data) == 'table' and data.undoOwner == guestID and type(data.id) == 'string' then
		local messageOperationID = data.undoId
		if type(messageOperationID) ~= 'string' or messageOperationID == '' then
			messageOperationID = data.id
		end
		if type(messageOperationID) == 'string' then
			local isLegacyTarget = hasLegacyOps and neededLegacyOps[messageOperationID]
			local pairIDs = neededPairs[messageOperationID]
			local isPairTarget = pairIDs and pairIDs[data.id]
			if isLegacyTarget or isPairTarget then
				if isLegacyTarget then
					latestByLegacyOp[messageOperationID] = {id = data.id, undoId = messageOperationID}
				end
				local byID = matchingIndices[messageOperationID]
				if not byID then
					byID = {}
					matchingIndices[messageOperationID] = byID
				end
				local indices = byID[data.id]
				if not indices then
					indices = {}
					byID[data.id] = indices
				end
				table.insert(indices, messageIndex)
			end
		end
	end
end

if hasLegacyOps then
	for index, entry in ipairs(history) do
		if type(entry) == 'string' then
			local resolved = latestByLegacyOp[entry]
			if resolved then
				history[index] = resolved
			end
		end
	end
end

local selectedID = nil
local selectedOperationID = nil
local selectedIndices = nil
local initialLength = #history
for attempt = 1, initialLength do
	local operation = table.remove(history)
	local id
	local operationID
	if type(operation) == 'table' then
		id = operation.id
		operationID = operation.undoId
	end
	if type(id) == 'string' and type(operationID) == 'string' then
		local byID = matchingIndices[operationID]
		local indices = byID and byID[id]
		if indices and #indices > 0 then
			selectedID = id
			selectedOperationID = operationID
			selectedIndices = indices
			break
		end
	end
end

if selectedIndices then
	local removed = {}
	for _, messageIndex in ipairs(selectedIndices) do
		local raw = messages[messageIndex]
		if not removed[raw] then
			redis.call('LREM', KEYS[2], 0, raw)
			removed[raw] = true
		end
	end
end

if #history == 0 then
	redis.call('HDEL', undoKey, guestID)
	if redis.call('EXISTS', undoKey) == 0 then
		redis.call('SREM', KEYS[4], undoKey)
	end
else
	redis.call('HSET', undoKey, guestID, cjson.encode(history))
end
if not selectedID then
	return {0, ''}
end
local result = cjson.decode(ARGV[3])
result.id = selectedID
result.undoId = selectedOperationID
result.undoOwner = guestID
redis.call('PUBLISH', ARGV[4], cjson.encode(result))
return {1, selectedID}
`

// updateBoardState は状態とGuestID単位のUndo履歴をRedisで更新する。
func updateBoardState(boardId, guestID string, msg []byte) (bool, string) {
	var data map[string]interface{}
	if err := json.Unmarshal(msg, &data); err != nil {
		return false, ""
	}
	if data == nil {
		return false, ""
	}

	msgType, _ := data["type"].(string)
	switch msgType {
	case "draw_step", "text":
		return updateBoardStateInRedis(boardId, msgType, msg, guestID), ""
	case "undo":
		return undoBoardStateInRedis(boardId, guestID, msg)
	case "clear":
		return updateBoardStateInRedis(boardId, msgType, msg, guestID), ""
	default:
		return false, ""
	}
}

func updateBoardStateInRedis(boardId, msgType string, msg []byte, guestID string) bool {
	result, err := rdb.Eval(ctx, updateBoardStateScript, []string{
		fmt.Sprintf(boardMetaKey, boardId),
		fmt.Sprintf(boardStateKey, boardId),
		fmt.Sprintf(boardUndoGenerationKey, boardId),
		fmt.Sprintf(boardUndoIndexKey, boardId),
	}, msgType, string(msg), guestID, boardId, channelName, boardUndoHistoryPrefix,
		int64(boardUndoHistoryTTL.Seconds()), boardUndoLegacyCleanupPrefix).Int64()
	if err != nil {
		log.Printf("Redis state update error for board %s: %v", boardId, err)
		return false
	}
	if result != 0 && result != 1 {
		log.Printf("Unexpected Redis state update result for board %s: %d", boardId, result)
	}
	return result == 1
}

func undoBoardStateInRedis(boardId, guestID string, msg []byte) (bool, string) {
	result, err := rdb.Eval(ctx, undoBoardStateScript, []string{
		fmt.Sprintf(boardMetaKey, boardId),
		fmt.Sprintf(boardStateKey, boardId),
		fmt.Sprintf(boardUndoGenerationKey, boardId),
		fmt.Sprintf(boardUndoIndexKey, boardId),
	}, guestID, boardId, string(msg), channelName, boardUndoHistoryPrefix).Result()
	if err != nil {
		log.Printf("Redis undo update error for board %s: %v", boardId, err)
		return false, ""
	}
	values, ok := result.([]interface{})
	if !ok || len(values) != 2 {
		log.Printf("Unexpected Redis undo result for board %s: %#v", boardId, result)
		return false, ""
	}
	updated, ok := values[0].(int64)
	if !ok {
		log.Printf("Unexpected Redis undo status for board %s: %#v", boardId, values[0])
		return false, ""
	}
	id, _ := values[1].(string)
	return updated == 1, id
}

func getMessageType(msg []byte) string {
	var data struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(msg, &data); err != nil {
		return ""
	}
	return data.Type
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
		if signalInitialSyncBarrier([]byte(msg.Payload)) {
			continue
		}
		// Redisから受け取ったメッセージを、対応するボードのクライアントに送信
		broadcastToLocalClients([]byte(msg.Payload))
	}
}

func publishBoardDeleted(boardId string) error {
	return rdb.Publish(ctx, boardDeletedChannelName, boardId).Err()
}

// signalInitialSyncBarrier は初期同期自身が発行したbarrierだけを消費し、
// 同じボードの同期中クライアントへ到達を通知する。
func signalInitialSyncBarrier(msg []byte) bool {
	var data struct {
		Type    string `json:"type"`
		BoardID string `json:"boardId"`
		Token   string `json:"token"`
	}
	if err := json.Unmarshal(msg, &data); err != nil || data.Type != initialSyncBarrierType || data.BoardID == "" || data.Token == "" {
		return false
	}

	clientsMu.Lock()
	clients := make([]*wsClient, 0, len(boardClients[data.BoardID]))
	for client := range boardClients[data.BoardID] {
		clients = append(clients, client)
	}
	clientsMu.Unlock()
	for _, client := range clients {
		client.signalSyncBarrier(data.Token)
	}
	return true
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
		if err := client.deliver(msg); err != nil {
			log.Printf("Write error: %v", err)
			if errors.Is(err, errPendingQueueLimitExceeded) {
				client.cancelSyncBarrier()
			}
			removeBoardClient(boardId, client)
			if closeErr := client.close(); closeErr != nil {
				log.Printf("Close error: %v", closeErr)
			}
		}
	}
}
