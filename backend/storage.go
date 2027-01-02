package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/go-redis/redis/v8"
	"github.com/google/uuid"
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
// EditPassword / ViewPassword は既存の平文Redisデータ読み取り互換用であり、新規保存では使用しない。
type Board struct {
	ID               string     `json:"id"`
	Title            string     `json:"title"`
	Visibility       Visibility `json:"visibility"`
	EditPasswordHash string     `json:"edit_password_hash,omitempty"`
	ViewPasswordHash string     `json:"view_password_hash,omitempty"`
	EditPassword     string     `json:"edit_password,omitempty"`
	ViewPassword     string     `json:"view_password,omitempty"`
	OwnerID          string     `json:"owner_id"`
	CreatedAt        time.Time  `json:"created_at"`
	UpdatedAt        time.Time  `json:"updated_at"`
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

	errBoardNotFound          = errors.New("board not found")
	errForbidden              = errors.New("forbidden")
	errTokenConflict          = errors.New("token key already exists")
	errGuestIdentityForbidden = errors.New("guest identity verification failed")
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

// getBoardWithRaw はRedisからボードと生のJSON文字列を取得する。
func getBoardWithRaw(boardId string) (*Board, string, error) {
	metaKey := fmt.Sprintf(boardMetaKey, boardId)
	boardData, err := rdb.Get(ctx, metaKey).Result()
	if err == redis.Nil {
		return nil, "", nil
	} else if err != nil {
		return nil, "", err
	}
	var board Board
	if err := json.Unmarshal([]byte(boardData), &board); err != nil {
		return nil, "", err
	}
	// 既存ボードのvisibilityデフォルト対応（マイグレーション）
	if board.Visibility == "" {
		board.Visibility = VisibilityPublic
	}
	return &board, boardData, nil
}

// getBoard はRedisからボードを取得する
func getBoard(boardId string) (*Board, error) {
	board, _, err := getBoardWithRaw(boardId)
	return board, err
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

const (
	passwordHashAlgorithm  = "pbkdf2-sha256"
	passwordHashIterations = 210000
	passwordSaltLength     = 16
	passwordKeyLength      = 32
)

// pbkdf2SHA256 は RFC 2898 / RFC 8018 準拠の PBKDF2-HMAC-SHA256 を標準ライブラリのみで計算する。
func pbkdf2SHA256(password, salt []byte, iter, keyLen int) []byte {
	hashLen := sha256.Size
	numBlocks := (keyLen + hashLen - 1) / hashLen

	var buf [4]byte
	dk := make([]byte, 0, numBlocks*hashLen)
	U := make([]byte, hashLen)
	for block := 1; block <= numBlocks; block++ {
		mac := hmac.New(sha256.New, password)
		mac.Write(salt)
		binary.BigEndian.PutUint32(buf[:], uint32(block))
		mac.Write(buf[:])
		dk = mac.Sum(dk)
		t := dk[len(dk)-hashLen:]
		copy(U, t)

		for n := 2; n <= iter; n++ {
			mac.Reset()
			mac.Write(U)
			U = U[:0]
			U = mac.Sum(U)
			for i := range U {
				t[i] ^= U[i]
			}
		}
	}
	return dk[:keyLen]
}

// hashPassword はソルト付き PBKDF2-HMAC-SHA256 ハッシュ文字列を生成する。
func hashPassword(password string) (string, error) {
	salt := make([]byte, passwordSaltLength)
	if _, err := randRead(salt); err != nil {
		return "", fmt.Errorf("failed to generate password salt: %w", err)
	}
	dk := pbkdf2SHA256([]byte(password), salt, passwordHashIterations, passwordKeyLength)
	return fmt.Sprintf(
		"$%s$i=%d$%s$%s",
		passwordHashAlgorithm,
		passwordHashIterations,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(dk),
	), nil
}

// verifyPasswordHash は保存済みの PBKDF2-HMAC-SHA256 ハッシュと入力パスワードを定数時間比較する。
func verifyPasswordHash(password, encodedHash string) bool {
	parts := strings.Split(encodedHash, "$")
	if len(parts) != 5 || parts[0] != "" || parts[1] != passwordHashAlgorithm {
		return false
	}
	if !strings.HasPrefix(parts[2], "i=") {
		return false
	}
	iterations, err := strconv.Atoi(strings.TrimPrefix(parts[2], "i="))
	if err != nil || iterations <= 0 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[3])
	if err != nil || len(salt) == 0 {
		return false
	}
	expectedDK, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(expectedDK) == 0 {
		return false
	}
	actualDK := pbkdf2SHA256([]byte(password), salt, iterations, len(expectedDK))
	return subtle.ConstantTimeCompare(actualDK, expectedDK) == 1
}

// verifyBoardPassword はボードの編集用・閲覧用パスワードを検証する。
// 戻り値: (role, matched, needsLegacyMigration)
func verifyBoardPassword(board *Board, password string) (Role, bool, bool) {
	if board == nil || password == "" {
		return "", false, false
	}
	hasLegacyPlaintext := board.EditPassword != "" || board.ViewPassword != ""

	if board.EditPasswordHash != "" {
		if verifyPasswordHash(password, board.EditPasswordHash) {
			return RoleEditor, true, hasLegacyPlaintext
		}
	} else if board.EditPassword != "" {
		if subtle.ConstantTimeCompare([]byte(password), []byte(board.EditPassword)) == 1 {
			return RoleEditor, true, true
		}
	}

	if board.ViewPasswordHash != "" {
		if verifyPasswordHash(password, board.ViewPasswordHash) {
			return RoleViewer, true, hasLegacyPlaintext
		}
	} else if board.ViewPassword != "" {
		if subtle.ConstantTimeCompare([]byte(password), []byte(board.ViewPassword)) == 1 {
			return RoleViewer, true, true
		}
	}

	return "", false, false
}

// migrateLegacyBoardPasswordsScript は現在のRedis上のボードJSONが移行前と一致する場合のみ原子的に更新する。
// 削除済み（キー不在）の場合は0を返し、再作成しない。競合で変更済みの場合は2を返す。
const migrateLegacyBoardPasswordsScript = `
local current = redis.call('GET', KEYS[1])
if not current then
	return 0
end
if current ~= ARGV[1] then
	return 2
end
redis.call('SET', KEYS[1], ARGV[2])
return 1
`

// migrateLegacyBoardPasswords は既存の平文パスワードをハッシュ化し、
// Redis上の現在のメタデータがexpectedRawと一致する場合のみ原子的に更新する。
func migrateLegacyBoardPasswords(board *Board, expectedRaw string) error {
	if board == nil || expectedRaw == "" {
		return nil
	}
	updated := *board
	changed := false

	if updated.EditPasswordHash == "" && updated.EditPassword != "" {
		hash, err := hashPassword(updated.EditPassword)
		if err != nil {
			return err
		}
		updated.EditPasswordHash = hash
		updated.EditPassword = ""
		changed = true
	} else if updated.EditPassword != "" {
		updated.EditPassword = ""
		changed = true
	}

	if updated.ViewPasswordHash == "" && updated.ViewPassword != "" {
		hash, err := hashPassword(updated.ViewPassword)
		if err != nil {
			return err
		}
		updated.ViewPasswordHash = hash
		updated.ViewPassword = ""
		changed = true
	} else if updated.ViewPassword != "" {
		updated.ViewPassword = ""
		changed = true
	}

	if !changed {
		return nil
	}

	data, err := json.Marshal(updated)
	if err != nil {
		return err
	}
	metaKey := fmt.Sprintf(boardMetaKey, updated.ID)
	result, err := rdb.Eval(ctx, migrateLegacyBoardPasswordsScript, []string{metaKey}, expectedRaw, string(data)).Int64()
	if err != nil {
		return err
	}
	// 0: 削除済み（復活させない）、2: 並行更新あり（上書きしない）はいずれも正常終了として扱う
	_ = result
	return nil
}

// hashToken は高エントロピーなランダムトークン（Owner Token / Guest Token）のSHA-256ハッシュを計算する。
func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// hashOwnerToken は作成者トークンのハッシュを計算する
func hashOwnerToken(token string) string {
	return hashToken(token)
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

	return subtle.ConstantTimeCompare([]byte(storedHash), []byte(hashOwnerToken(token))) == 1
}

// refreshGuestTokenTTLScript は保存済みハッシュが一致する場合のみGuest TokenのTTLを延長する。
const refreshGuestTokenTTLScript = `
local stored = redis.call('GET', KEYS[1])
if stored and stored == ARGV[1] then
	redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
	return 1
end
return 0
`

// resolveOrIssueGuestIdentity はサーバー側で検証済みのGuestIDを返す。
// 登録済みのGuestIDに対して正しいguest_tokenが提示されない場合は拒否し、TTLは延長しない。
// 正しいguest_tokenが提示された場合はTTLを延長する。
// 未登録・期限切れまたは未指定の場合はクライアント指定値を使わず、新しいGuestIDとguest_tokenを発行する。
func resolveOrIssueGuestIdentity(requestedGuestID, requestedGuestToken string) (string, string, error) {
	trimmedID := strings.TrimSpace(requestedGuestID)
	if trimmedID != "" {
		key := fmt.Sprintf(guestTokenKey, trimmedID)
		storedHash, err := rdb.Get(ctx, key).Result()
		if err == nil {
			providedHash := hashToken(requestedGuestToken)
			if requestedGuestToken != "" &&
				subtle.ConstantTimeCompare([]byte(storedHash), []byte(providedHash)) == 1 {
				if _, expErr := rdb.Eval(ctx, refreshGuestTokenTTLScript, []string{key}, providedHash, int64(guestTokenTTL.Seconds())).Result(); expErr != nil {
					return "", "", expErr
				}
				return trimmedID, "", nil
			}
			return "", "", errGuestIdentityForbidden
		} else if err != redis.Nil {
			return "", "", err
		}
	}

	newGuestID := "guest-" + uuid.New().String()
	newGuestToken, err := generateToken(32)
	if err != nil {
		return "", "", err
	}
	key := fmt.Sprintf(guestTokenKey, newGuestID)
	ok, err := rdb.SetNX(ctx, key, hashToken(newGuestToken), guestTokenTTL).Result()
	if err != nil {
		return "", "", err
	}
	if !ok {
		return "", "", errTokenConflict
	}
	return newGuestID, newGuestToken, nil
}

const (
	// プライベートボードのパスワード認証失敗制限（同一IP×ボード）
	joinPasswordIPBoardLimit  = 10
	joinPasswordIPBoardWindow = 5 * time.Minute

	// プライベートボードのパスワード認証失敗制限（ボード全体）
	joinPasswordBoardLimit  = 60
	joinPasswordBoardWindow = 5 * time.Minute

	// 招待トークン使用APIの試行制限（同一IP）
	inviteUseIPLimit  = 30
	inviteUseIPWindow = 1 * time.Minute
)

// incrementRateLimitScript は固定ウィンドウ方式でレート制限カウンタを原子的に更新する。
// 戻り値: {allowed (1=許可, 0=超過), ttlSeconds}
const incrementRateLimitScript = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
	redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
	redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
	ttl = tonumber(ARGV[2])
end
local limit = tonumber(ARGV[1])
if current > limit then
	return {0, ttl}
end
return {1, ttl}
`

// checkRateLimitExceeded はカウンタを増やさずに既に上限へ達しているか確認する。
// Redis障害時はエラーを返し、呼び出し元はフェイルクローズ（503）で拒否する。
func checkRateLimitExceeded(key string, limit int64) (bool, int64, error) {
	raw, err := rdb.Get(ctx, key).Result()
	if err == redis.Nil {
		return false, 0, nil
	}
	if err != nil {
		return false, 0, err
	}
	count, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return false, 0, err
	}
	if count < limit {
		return false, 0, nil
	}
	ttl, err := rdb.TTL(ctx, key).Result()
	if err != nil {
		return false, 0, err
	}
	retryAfter := int64(ttl.Seconds())
	if retryAfter < 1 {
		retryAfter = 1
	}
	return true, retryAfter, nil
}

// consumeRateLimit はカウンタを原子的に+1し、上限超過の有無とRetry-After秒数を返す。
func consumeRateLimit(key string, limit int64, window time.Duration) (bool, int64, error) {
	res, err := rdb.Eval(ctx, incrementRateLimitScript, []string{key}, limit, int64(window.Seconds())).Slice()
	if err != nil {
		return false, 0, err
	}
	if len(res) != 2 {
		return false, 0, fmt.Errorf("unexpected rate limit script result: %v", res)
	}
	allowed, ok1 := res[0].(int64)
	ttlSec, ok2 := res[1].(int64)
	if !ok1 || !ok2 {
		return false, 0, fmt.Errorf("unexpected rate limit script types: %v", res)
	}
	if ttlSec < 1 {
		ttlSec = 1
	}
	return allowed == 1, ttlSec, nil
}

// extractClientIP はクライアントIPを取得する。
// X-Forwarded-For は TRUST_PROXY=true が明示的に設定された場合のみ先頭の有効なIPを採用し、
// それ以外では RemoteAddr を使用する（無条件にヘッダーを信用しない）。
func extractClientIP(r *http.Request) string {
	if strings.EqualFold(strings.TrimSpace(os.Getenv("TRUST_PROXY")), "true") {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			for _, part := range strings.Split(xff, ",") {
				candidate := strings.TrimSpace(part)
				if ip := net.ParseIP(candidate); ip != nil {
					return ip.String()
				}
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		if ip := net.ParseIP(host); ip != nil {
			return ip.String()
		}
		return host
	}
	if ip := net.ParseIP(strings.TrimSpace(r.RemoteAddr)); ip != nil {
		return ip.String()
	}
	return "unknown"
}

func rateLimitIPBoardPasswordKey(ip, boardID string) string {
	return rateLimitKeyPrefix + "join-pw:ip:" + hashToken(ip) + ":board:" + boardID
}

func rateLimitBoardPasswordKey(boardID string) string {
	return rateLimitKeyPrefix + "join-pw:board:" + boardID
}

func rateLimitInviteIPKey(ip string) string {
	return rateLimitKeyPrefix + "invite:ip:" + hashToken(ip)
}
