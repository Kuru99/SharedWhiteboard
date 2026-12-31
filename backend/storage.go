package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/go-redis/redis/v8"
)

// Role はボードへのアクセス権限
type Role string

const (
	RoleEditor Role = "editor"
	RoleViewer Role = "viewer"
)

// Visibility はボードの公開範囲
type Visibility string

const (
	VisibilityPublic  Visibility = "public"
	VisibilityPrivate Visibility = "private"
)

// Board はホワイトボードのメタデータ
type Board struct {
	ID           string     `json:"id"`
	Title        string     `json:"title"`
	Visibility   Visibility `json:"visibility"`
	EditPassword string     `json:"edit_password,omitempty"`
	ViewPassword string     `json:"view_password,omitempty"`
	OwnerID      string     `json:"owner_id"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
}

// BoardPublic は機密情報をJSON応答に含めない公開用メタデータ
type BoardPublic struct {
	ID         string     `json:"id"`
	Title      string     `json:"title"`
	Visibility Visibility `json:"visibility"`
	OwnerID    string     `json:"-"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
}

// Session はアクセストークンに紐づく権限情報
type Session struct {
	BoardID   string    `json:"board_id"`
	Role      Role      `json:"role"`
	GuestID   string    `json:"guest_id"`
	CreatedAt time.Time `json:"created_at"`
}

// InviteToken は招待トークン
type InviteToken struct {
	BoardID   string    `json:"board_id"`
	Role      Role      `json:"role"`
	CreatedAt time.Time `json:"created_at"`
}

const sessionTTL = 30 * 24 * time.Hour

var (
	randRead = rand.Read
	randInt  = rand.Int

	errBoardNotFound = errors.New("board not found")
	errForbidden     = errors.New("forbidden")
	errTokenConflict = errors.New("token key already exists")
)

const createBoardScript = `
local isPublic = ARGV[3] == '1'
local hasSession = ARGV[4] == '1'

local function keyType(key)
	return redis.call('TYPE', key).ok
end

local function requireType(key, expected)
	local t = keyType(key)
	if t ~= 'none' and t ~= expected then
		return false
	end
	return true
end

if not requireType(KEYS[1], 'string') then return -1 end
if not requireType(KEYS[2], 'string') then return -2 end
if not requireType(KEYS[3], 'set') then return -3 end
if isPublic and not requireType(KEYS[4], 'set') then return -4 end
if hasSession then
	if not requireType(KEYS[5], 'string') then return -5 end
	if not requireType(KEYS[6], 'set') then return -6 end
end

if keyType(KEYS[1]) ~= 'none' then return -11 end
if keyType(KEYS[2]) ~= 'none' then return -12 end
if hasSession and keyType(KEYS[5]) ~= 'none' then return -13 end

redis.call('SET', KEYS[1], ARGV[1])
redis.call('SET', KEYS[2], ARGV[2])
redis.call('SADD', KEYS[3], ARGV[5])
if isPublic then
	redis.call('SADD', KEYS[4], ARGV[5])
end
if hasSession then
	local ttl = tonumber(ARGV[8])
	redis.call('SET', KEYS[5], ARGV[6], 'EX', ttl)
	redis.call('SADD', KEYS[6], ARGV[7])
	redis.call('EXPIRE', KEYS[6], ttl)
end

return 1
`

const createSessionScript = `
local function keyType(key)
	return redis.call('TYPE', key).ok
end

local metaType = keyType(KEYS[1])
if metaType == 'none' then
	return 0
end
if metaType ~= 'string' then
	return -1
end
if keyType(KEYS[2]) ~= 'none' then
	return -2
end
local sessionsType = keyType(KEYS[3])
if sessionsType ~= 'none' and sessionsType ~= 'set' then
	return -3
end

local ttl = tonumber(ARGV[3])
redis.call('SET', KEYS[2], ARGV[1], 'EX', ttl)
redis.call('SADD', KEYS[3], ARGV[2])
redis.call('EXPIRE', KEYS[3], ttl)
return 1
`

const createInviteScript = `
local function keyType(key)
	return redis.call('TYPE', key).ok
end

local metaType = keyType(KEYS[1])
if metaType == 'none' then
	return 0
end
if metaType ~= 'string' then
	return -1
end
if keyType(KEYS[2]) ~= 'none' then
	return -2
end
local invitesType = keyType(KEYS[3])
if invitesType ~= 'none' and invitesType ~= 'set' then
	return -3
end

redis.call('SET', KEYS[2], ARGV[1])
redis.call('SADD', KEYS[3], ARGV[2])
return 1
`

const deleteBoardScript = `
local function keyType(key)
	return redis.call('TYPE', key).ok
end

local function requireType(key, expected)
	local t = keyType(key)
	if t ~= 'none' and t ~= expected then
		return false
	end
	return true
end

local boardId = ARGV[1]
local checkOwner = ARGV[2] == '1'
local expectedOwnerHash = ARGV[3]
local sessionPrefix = ARGV[4]
local invitePrefix = ARGV[5]
local deletedChannel = ARGV[6]

local metaKey = KEYS[1]
local stateKey = KEYS[2]
local undoGenKey = KEYS[3]
local undoIndexKey = KEYS[4]
local legacyCleanupKey = KEYS[5]
local ownerKey = KEYS[6]
local sessionsKey = KEYS[7]
local invitesKey = KEYS[8]
local boardsIdxKey = KEYS[9]
local allBoardsIdxKey = KEYS[10]

local metaType = keyType(metaKey)
if metaType == 'none' then
	return 0
end
if metaType ~= 'string' then
	return -1
end

if not requireType(stateKey, 'list') then return -2 end
if not requireType(undoGenKey, 'string') then return -3 end
if not requireType(undoIndexKey, 'set') then return -4 end
if not requireType(legacyCleanupKey, 'string') then return -5 end
if not requireType(ownerKey, 'string') then return -6 end
if not requireType(sessionsKey, 'set') then return -7 end
if not requireType(invitesKey, 'set') then return -8 end
if not requireType(boardsIdxKey, 'set') then return -9 end
if not requireType(allBoardsIdxKey, 'set') then return -10 end

if checkOwner then
	local storedHash = redis.call('GET', ownerKey)
	if not storedHash or storedHash ~= expectedOwnerHash then
		return 2
	end
end

local undoHistoryKeys = {}
if keyType(undoIndexKey) == 'set' then
	undoHistoryKeys = redis.call('SMEMBERS', undoIndexKey)
	for _, key in ipairs(undoHistoryKeys) do
		local t = keyType(key)
		if t ~= 'none' and t ~= 'hash' and t ~= 'list' then
			return -11
		end
	end
end

local sessionKeys = {}
if keyType(sessionsKey) == 'set' then
	local sessionTokens = redis.call('SMEMBERS', sessionsKey)
	for _, token in ipairs(sessionTokens) do
		local key = sessionPrefix .. token
		if not requireType(key, 'string') then
			return -12
		end
		table.insert(sessionKeys, key)
	end
end

local inviteKeys = {}
if keyType(invitesKey) == 'set' then
	local inviteTokens = redis.call('SMEMBERS', invitesKey)
	for _, token in ipairs(inviteTokens) do
		local key = invitePrefix .. token
		if not requireType(key, 'string') then
			return -13
		end
		table.insert(inviteKeys, key)
	end
end

local keysToDelete = {
	metaKey,
	stateKey,
	undoGenKey,
	undoIndexKey,
	legacyCleanupKey,
	ownerKey,
	sessionsKey,
	invitesKey,
}
for _, key in ipairs(undoHistoryKeys) do
	table.insert(keysToDelete, key)
end
for _, key in ipairs(sessionKeys) do
	table.insert(keysToDelete, key)
end
for _, key in ipairs(inviteKeys) do
	table.insert(keysToDelete, key)
end

for i = 1, #keysToDelete, 500 do
	local last = i + 499
	if last > #keysToDelete then
		last = #keysToDelete
	end
	redis.call('DEL', unpack(keysToDelete, i, last))
end

redis.call('SREM', boardsIdxKey, boardId)
redis.call('SREM', allBoardsIdxKey, boardId)
redis.call('PUBLISH', deletedChannel, boardId)

return 1
`

// generateToken はランダムなトークンを生成する
func generateToken(length int) (string, error) {
	if length < 0 {
		return "", fmt.Errorf("token length must not be negative: %d", length)
	}
	bytes := make([]byte, length)
	if _, err := randRead(bytes); err != nil {
		return "", fmt.Errorf("failed to generate random token: %w", err)
	}
	return hex.EncodeToString(bytes), nil
}

// generatePassword は短い入力しやすいパスワードを生成する
func generatePassword() (string, error) {
	const chars = "abcdefghjkmnpqrstuvwxyz23456789"
	max := big.NewInt(int64(len(chars)))
	result := make([]byte, 8)
	for i := range result {
		n, err := randInt(rand.Reader, max)
		if err != nil {
			return "", fmt.Errorf("failed to generate random password: %w", err)
		}
		result[i] = chars[n.Int64()]
	}
	return string(result), nil
}

// getBoard はRedisからボードを取得する
func getBoard(boardId string) (*Board, error) {
	metaKey := fmt.Sprintf(boardMetaKey, boardId)
	boardData, err := rdb.Get(ctx, metaKey).Result()
	if err == redis.Nil {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	var board Board
	if err := json.Unmarshal([]byte(boardData), &board); err != nil {
		return nil, err
	}
	// 既存ボードのvisibilityデフォルト対応（マイグレーション）
	if board.Visibility == "" {
		board.Visibility = VisibilityPublic
	}
	return &board, nil
}

// resolveSession はボードに紐づく有効なSessionを取得する。
func resolveSession(boardId, accessToken string, board *Board) (*Session, bool) {
	if board == nil || board.ID != boardId || accessToken == "" {
		return nil, false
	}

	sessKey := fmt.Sprintf(sessionKey, accessToken)
	sessData, err := rdb.Get(ctx, sessKey).Result()
	if err != nil {
		return nil, false
	}
	var sess Session
	if err := json.Unmarshal([]byte(sessData), &sess); err != nil {
		return nil, false
	}
	if sess.BoardID != boardId || strings.TrimSpace(sess.GuestID) == "" ||
		(sess.Role != RoleEditor && sess.Role != RoleViewer) {
		return nil, false
	}
	return &sess, true
}

// resolveRole はSessionの有効性を確認してロールを返す。
func resolveRole(boardId, accessToken string, board *Board) (Role, bool) {
	sess, ok := resolveSession(boardId, accessToken, board)
	if !ok {
		return "", false
	}
	return sess.Role, true
}

// createBoardAtomically はボード本体・Owner Token・一覧登録・Private BoardのOwner Sessionを原子的に保存する。
func createBoardAtomically(boardId string, boardData []byte, ownerToken string, visibility Visibility, accessToken string, sessData []byte) error {
	isPublic := "0"
	if visibility == VisibilityPublic {
		isPublic = "1"
	}
	hasSession := "0"
	sessKey := ""
	sessionsKey := ""
	if visibility == VisibilityPrivate {
		hasSession = "1"
		sessKey = fmt.Sprintf(sessionKey, accessToken)
		sessionsKey = fmt.Sprintf(boardSessionsKey, boardId)
	}

	result, err := rdb.Eval(ctx, createBoardScript, []string{
		fmt.Sprintf(boardMetaKey, boardId),
		fmt.Sprintf(ownerTokenKey, boardId),
		allBoardsKey,
		boardsIndexKey,
		sessKey,
		sessionsKey,
	},
		string(boardData),
		hashOwnerToken(ownerToken),
		isPublic,
		hasSession,
		boardId,
		string(sessData),
		accessToken,
		int64(sessionTTL.Seconds()),
	).Int64()
	if err != nil {
		return fmt.Errorf("failed to create board atomically: %w", err)
	}
	if result != 1 {
		return fmt.Errorf("failed to create board atomically: code=%d", result)
	}
	return nil
}

// createSession はセッショントークンを発行してRedisに原子的に保存する
func createSession(boardId string, role Role, guestId string) (string, error) {
	if strings.TrimSpace(guestId) == "" {
		return "", fmt.Errorf("guest ID must not be empty")
	}
	token, err := generateToken(24)
	if err != nil {
		return "", err
	}
	sess := Session{
		BoardID:   boardId,
		Role:      role,
		GuestID:   guestId,
		CreatedAt: time.Now(),
	}
	sessData, err := json.Marshal(sess)
	if err != nil {
		return "", err
	}
	result, err := rdb.Eval(ctx, createSessionScript, []string{
		fmt.Sprintf(boardMetaKey, boardId),
		fmt.Sprintf(sessionKey, token),
		fmt.Sprintf(boardSessionsKey, boardId),
	}, string(sessData), token, int64(sessionTTL.Seconds())).Int64()
	if err != nil {
		return "", err
	}
	switch result {
	case 1:
		return token, nil
	case 0:
		return "", errBoardNotFound
	case -2:
		return "", errTokenConflict
	default:
		return "", fmt.Errorf("failed to create session: code=%d", result)
	}
}

// createInvite は招待トークンを発行してRedisに原子的に保存する（TTLなし）。
func createInvite(boardId string, role Role) (string, error) {
	token, err := generateToken(20)
	if err != nil {
		return "", err
	}
	invite := InviteToken{
		BoardID:   boardId,
		Role:      role,
		CreatedAt: time.Now(),
	}
	inviteData, err := json.Marshal(invite)
	if err != nil {
		return "", err
	}
	result, err := rdb.Eval(ctx, createInviteScript, []string{
		fmt.Sprintf(boardMetaKey, boardId),
		fmt.Sprintf(inviteTokenKey, token),
		fmt.Sprintf(boardInvitesKey, boardId),
	}, string(inviteData), token).Int64()
	if err != nil {
		return "", err
	}
	switch result {
	case 1:
		return token, nil
	case 0:
		return "", errBoardNotFound
	case -2:
		return "", errTokenConflict
	default:
		return "", fmt.Errorf("failed to create invite: code=%d", result)
	}
}

// deleteBoardAtomically はボード本体・関連データ・一覧登録の削除と削除通知を原子的に実行する。
func deleteBoardAtomically(boardId, ownerToken string, checkOwner bool) error {
	checkOwnerFlag := "0"
	expectedOwnerHash := ""
	if checkOwner {
		checkOwnerFlag = "1"
		expectedOwnerHash = hashOwnerToken(ownerToken)
	}

	result, err := rdb.Eval(ctx, deleteBoardScript, []string{
		fmt.Sprintf(boardMetaKey, boardId),
		fmt.Sprintf(boardStateKey, boardId),
		fmt.Sprintf(boardUndoGenerationKey, boardId),
		fmt.Sprintf(boardUndoIndexKey, boardId),
		fmt.Sprintf(boardUndoLegacyCleanupKey, boardId),
		fmt.Sprintf(ownerTokenKey, boardId),
		fmt.Sprintf(boardSessionsKey, boardId),
		fmt.Sprintf(boardInvitesKey, boardId),
		boardsIndexKey,
		allBoardsKey,
	},
		boardId,
		checkOwnerFlag,
		expectedOwnerHash,
		strings.TrimSuffix(sessionKey, "%s"),
		strings.TrimSuffix(inviteTokenKey, "%s"),
		boardDeletedChannelName,
	).Int64()
	if err != nil {
		return fmt.Errorf("failed to delete board atomically: %w", err)
	}
	switch result {
	case 1:
		return nil
	case 0:
		return errBoardNotFound
	case 2:
		return errForbidden
	default:
		return fmt.Errorf("failed to delete board atomically: code=%d", result)
	}
}

// hashOwnerToken は作成者トークンのハッシュを計算する
func hashOwnerToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// saveOwnerToken は作成者トークンのハッシュを保存する
func saveOwnerToken(boardId, token string) error {
	key := fmt.Sprintf(ownerTokenKey, boardId)
	return rdb.Set(ctx, key, hashOwnerToken(token), 0).Err()
}

// verifyOwnerToken は作成者トークンを検証する
func verifyOwnerToken(boardId, token string) bool {
	if token == "" {
		return false
	}

	key := fmt.Sprintf(ownerTokenKey, boardId)
	storedHash, err := rdb.Get(ctx, key).Result()
	if err != nil {
		return false
	}

	return storedHash == hashOwnerToken(token)
}
