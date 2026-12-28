package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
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

// generateToken はランダムなトークンを生成する
func generateToken(length int) string {
	bytes := make([]byte, length)
	rand.Read(bytes)
	return hex.EncodeToString(bytes)
}

// generatePassword は短い入力しやすいパスワードを生成する
func generatePassword() string {
	const chars = "abcdefghjkmnpqrstuvwxyz23456789"
	bytes := make([]byte, 8)
	rand.Read(bytes)
	result := make([]byte, 8)
	for i, b := range bytes {
		result[i] = chars[int(b)%len(chars)]
	}
	return string(result)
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

// createSession はセッショントークンを発行してRedisに保存する
func createSession(boardId string, role Role, guestId string) (string, error) {
	if strings.TrimSpace(guestId) == "" {
		return "", fmt.Errorf("guest ID must not be empty")
	}
	token := generateToken(24)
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
	key := fmt.Sprintf(sessionKey, token)
	sessionsKey := fmt.Sprintf(boardSessionsKey, boardId)
	// セッションは30日間有効
	const sessionTTL = 30 * 24 * time.Hour
	_, err = rdb.TxPipelined(ctx, func(pipe redis.Pipeliner) error {
		pipe.Set(ctx, key, string(sessData), sessionTTL)
		pipe.SAdd(ctx, sessionsKey, token)
		pipe.Expire(ctx, sessionsKey, sessionTTL)
		return nil
	})
	if err != nil {
		return "", err
	}
	return token, nil
}

// deleteBoardData はボード本体とボードに紐づくセッション・招待データを削除する。
func deleteBoardData(boardId string) error {
	sessionsKey := fmt.Sprintf(boardSessionsKey, boardId)
	invitesKey := fmt.Sprintf(boardInvitesKey, boardId)
	undoIndexKey := fmt.Sprintf(boardUndoIndexKey, boardId)

	sessionTokens, err := rdb.SMembers(ctx, sessionsKey).Result()
	if err != nil {
		return fmt.Errorf("failed to get board sessions: %w", err)
	}
	inviteTokens, err := rdb.SMembers(ctx, invitesKey).Result()
	if err != nil {
		return fmt.Errorf("failed to get board invites: %w", err)
	}
	undoHistoryKeys, err := rdb.SMembers(ctx, undoIndexKey).Result()
	if err != nil {
		return fmt.Errorf("failed to get board undo histories: %w", err)
	}

	keys := []string{
		fmt.Sprintf(boardMetaKey, boardId),
		fmt.Sprintf(boardStateKey, boardId),
		fmt.Sprintf(boardUndoGenerationKey, boardId),
		undoIndexKey,
		fmt.Sprintf(boardUndoLegacyCleanupKey, boardId),
		fmt.Sprintf(ownerTokenKey, boardId),
		sessionsKey,
		invitesKey,
	}
	keys = append(keys, undoHistoryKeys...)
	for _, token := range sessionTokens {
		keys = append(keys, fmt.Sprintf(sessionKey, token))
	}
	for _, token := range inviteTokens {
		keys = append(keys, fmt.Sprintf(inviteTokenKey, token))
	}
	return rdb.Del(ctx, keys...).Err()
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
