package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-redis/redis/v8"
	"github.com/google/uuid"
)

// boardCreateResponse は作成直後のみ生成した平文パスワードを返すためのレスポンス型。
// ハッシュ値（edit_password_hash / view_password_hash）は含めない。
type boardCreateResponse struct {
	ID           string     `json:"id"`
	Title        string     `json:"title"`
	Visibility   Visibility `json:"visibility"`
	EditPassword string     `json:"edit_password,omitempty"`
	ViewPassword string     `json:"view_password,omitempty"`
	OwnerID      string     `json:"owner_id"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
}

func toBoardPublic(board *Board) BoardPublic {
	return BoardPublic{
		ID:         board.ID,
		Title:      board.Title,
		Visibility: board.Visibility,
		OwnerID:    board.OwnerID,
		CreatedAt:  board.CreatedAt,
		UpdatedAt:  board.UpdatedAt,
	}
}

func extractAccessTokenFromRequest(r *http.Request) string {
	if token := strings.TrimSpace(r.Header.Get("X-Access-Token")); token != "" {
		return token
	}
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
		return strings.TrimSpace(authHeader[7:])
	}
	return strings.TrimSpace(r.URL.Query().Get("accessToken"))
}

// handleGetBoards は公開ボードの一覧を返す。
// クライアント指定のownerIdによる非公開ボード取得は許可しない。
func handleGetBoards(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	boardIds, err := rdb.SMembers(ctx, allBoardsKey).Result()
	if err != nil {
		// 後方互換: allBoardsKeyがない場合はboardsIndexKeyを使う
		boardIds, err = rdb.SMembers(ctx, boardsIndexKey).Result()
		if err != nil {
			log.Printf("Failed to get board IDs: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}
	}

	boards := []BoardPublic{}
	for _, boardId := range boardIds {
		board, err := getBoard(boardId)
		if err != nil || board == nil {
			continue
		}
		if board.Visibility == VisibilityPrivate {
			continue
		}
		boards = append(boards, toBoardPublic(board))
	}

	json.NewEncoder(w).Encode(boards)
}

// handleGetMyBoards は公開ボードと、owner_tokenの検証に成功した自分の非公開ボードを返す。
func handleGetMyBoards(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		OwnerTokens map[string]string `json:"owner_tokens"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", http.StatusBadRequest)
		return
	}

	boardIds, err := rdb.SMembers(ctx, allBoardsKey).Result()
	if err != nil {
		boardIds, err = rdb.SMembers(ctx, boardsIndexKey).Result()
		if err != nil {
			log.Printf("Failed to get board IDs: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}
	}

	boards := []BoardPublic{}
	for _, boardId := range boardIds {
		board, err := getBoard(boardId)
		if err != nil || board == nil {
			continue
		}
		if board.Visibility == VisibilityPrivate {
			ownerToken := req.OwnerTokens[board.ID]
			if ownerToken == "" || !verifyOwnerToken(board.ID, ownerToken) {
				continue
			}
		}
		boards = append(boards, toBoardPublic(board))
	}

	json.NewEncoder(w).Encode(boards)
}

// handleBoardInfo はボードの公開情報を返す（パスワード・ハッシュ除く）。
// 非公開ボードは有効なSessionトークンまたはOwner Tokenで認証された場合のみ返す。
func handleBoardInfo(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	boardId := r.URL.Query().Get("boardId")
	if boardId == "" {
		http.Error(w, "boardId is required", http.StatusBadRequest)
		return
	}

	board, err := getBoard(boardId)
	if err != nil {
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}
	if board == nil {
		http.Error(w, "Board not found", http.StatusNotFound)
		return
	}

	if board.Visibility == VisibilityPrivate {
		accessToken := extractAccessTokenFromRequest(r)
		ownerToken := strings.TrimSpace(r.Header.Get("X-Owner-Token"))
		_, hasValidSession := resolveSession(boardId, accessToken, board)
		hasValidOwner := ownerToken != "" && verifyOwnerToken(boardId, ownerToken)
		if !hasValidSession && !hasValidOwner {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
	}

	json.NewEncoder(w).Encode(toBoardPublic(board))
}

// handleCreateBoard は新しいボードを作成する
func handleCreateBoard(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		Title      string     `json:"title"`
		Visibility Visibility `json:"visibility"`
		OwnerID    string     `json:"owner_id"`
		GuestToken string     `json:"guest_token"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		log.Printf("Failed to decode request: %v", err)
		http.Error(w, "Invalid request", http.StatusBadRequest)
		return
	}

	if req.Title == "" {
		req.Title = "Untitled Board"
	}
	if req.Visibility == "" {
		req.Visibility = VisibilityPublic
	}
	if req.Visibility != VisibilityPublic && req.Visibility != VisibilityPrivate {
		http.Error(w, "Invalid visibility", http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(req.OwnerID) == "" {
		req.OwnerID = "anonymous"
	}

	// 作成者専用トークンを生成する
	ownerToken, err := generateToken(32)
	if err != nil {
		log.Printf("Failed to generate owner token: %v", err)
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}
	boardId := uuid.New().String()
	now := time.Now()
	board := Board{
		ID:         boardId,
		Title:      req.Title,
		Visibility: req.Visibility,
		OwnerID:    req.OwnerID,
		CreatedAt:  now,
		UpdatedAt:  now,
	}

	// プライベートボードはパスワード（ハッシュのみ保存）とオーナー用Sessionを事前に生成する
	accessToken := ""
	var sessData []byte
	plainEditPassword := ""
	plainViewPassword := ""
	issuedGuestID := ""
	issuedGuestToken := ""
	if req.Visibility == VisibilityPrivate {
		plainEditPassword, err = generatePassword()
		if err != nil {
			log.Printf("Failed to generate edit password: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}
		plainViewPassword, err = generatePassword()
		if err != nil {
			log.Printf("Failed to generate view password: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}
		board.EditPasswordHash, err = hashPassword(plainEditPassword)
		if err != nil {
			log.Printf("Failed to hash edit password: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}
		board.ViewPasswordHash, err = hashPassword(plainViewPassword)
		if err != nil {
			log.Printf("Failed to hash view password: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}

		guestID, newGuestToken, err := resolveOrIssueGuestIdentity(req.OwnerID, req.GuestToken)
		if err != nil {
			if errors.Is(err, errGuestIdentityForbidden) {
				http.Error(w, "Unauthorized", http.StatusUnauthorized)
				return
			}
			log.Printf("Failed to resolve guest identity: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}
		issuedGuestID = guestID
		issuedGuestToken = newGuestToken
		board.OwnerID = guestID

		accessToken, err = generateToken(24)
		if err != nil {
			log.Printf("Failed to generate owner access token: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}
		sessData, err = json.Marshal(Session{
			BoardID:   boardId,
			Role:      RoleEditor,
			GuestID:   guestID,
			CreatedAt: now,
		})
		if err != nil {
			log.Printf("Failed to marshal owner session: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			return
		}
	}

	boardData, err := json.Marshal(board)
	if err != nil {
		log.Printf("Failed to marshal board: %v", err)
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	if err := createBoardAtomically(boardId, boardData, ownerToken, req.Visibility, accessToken, sessData); err != nil {
		if issuedGuestToken != "" {
			if delErr := rdb.Del(ctx, fmt.Sprintf(guestTokenKey, issuedGuestID)).Err(); delErr != nil {
				log.Printf("Failed to rollback guest token for guest %s: %v", issuedGuestID, delErr)
			}
		}
		log.Printf("Failed to create board atomically: %v", err)
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	resp := map[string]interface{}{
		"board": boardCreateResponse{
			ID:           board.ID,
			Title:        board.Title,
			Visibility:   board.Visibility,
			EditPassword: plainEditPassword,
			ViewPassword: plainViewPassword,
			OwnerID:      board.OwnerID,
			CreatedAt:    board.CreatedAt,
			UpdatedAt:    board.UpdatedAt,
		},
		"access_token": accessToken,
		"owner_token":  ownerToken,
	}
	if issuedGuestID != "" {
		resp["guest_id"] = issuedGuestID
	}
	if issuedGuestToken != "" {
		resp["guest_token"] = issuedGuestToken
	}

	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(resp)
}

func writeRateLimitError(w http.ResponseWriter, retryAfter int64) {
	if retryAfter < 1 {
		retryAfter = 1
	}
	w.Header().Set("Retry-After", strconv.FormatInt(retryAfter, 10))
	http.Error(w, "Too many requests", http.StatusTooManyRequests)
}

// handleJoinBoard は公開参加またはパスワード入室のSessionトークンを発行する。
func handleJoinBoard(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		BoardID    string `json:"board_id"`
		Password   string `json:"password"`
		GuestID    string `json:"guest_id"`
		GuestToken string `json:"guest_token"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", http.StatusBadRequest)
		return
	}

	board, rawBoard, err := getBoardWithRaw(req.BoardID)
	if err != nil || board == nil {
		http.Error(w, "Board not found", http.StatusNotFound)
		return
	}

	if board.Visibility != VisibilityPublic && board.Visibility != VisibilityPrivate {
		http.Error(w, "Invalid board visibility", http.StatusBadRequest)
		return
	}

	role := RoleEditor
	if board.Visibility == VisibilityPrivate {
		clientIP := extractClientIP(r)
		ipKey := rateLimitIPBoardPasswordKey(clientIP, board.ID)
		boardKey := rateLimitBoardPasswordKey(board.ID)

		ipExceeded, ipRetry, err := checkRateLimitExceeded(ipKey, joinPasswordIPBoardLimit)
		if err != nil {
			log.Printf("Failed to check IP/board password rate limit: %v", err)
			http.Error(w, "Service Unavailable", http.StatusServiceUnavailable)
			return
		}
		boardExceeded, boardRetry, err := checkRateLimitExceeded(boardKey, joinPasswordBoardLimit)
		if err != nil {
			log.Printf("Failed to check board password rate limit: %v", err)
			http.Error(w, "Service Unavailable", http.StatusServiceUnavailable)
			return
		}
		if ipExceeded || boardExceeded {
			retryAfter := ipRetry
			if boardExceeded && boardRetry > retryAfter {
				retryAfter = boardRetry
			}
			writeRateLimitError(w, retryAfter)
			return
		}

		recordPasswordFailure := func() {
			ipAllowed, ipRetryAfter, ipErr := consumeRateLimit(ipKey, joinPasswordIPBoardLimit, joinPasswordIPBoardWindow)
			if ipErr != nil {
				log.Printf("Failed to update IP/board password rate limit: %v", ipErr)
				http.Error(w, "Service Unavailable", http.StatusServiceUnavailable)
				return
			}
			boardAllowed, boardRetryAfter, boardErr := consumeRateLimit(boardKey, joinPasswordBoardLimit, joinPasswordBoardWindow)
			if boardErr != nil {
				log.Printf("Failed to update board password rate limit: %v", boardErr)
				http.Error(w, "Service Unavailable", http.StatusServiceUnavailable)
				return
			}
			if !ipAllowed || !boardAllowed {
				retryAfter := ipRetryAfter
				if !boardAllowed && boardRetryAfter > retryAfter {
					retryAfter = boardRetryAfter
				}
				writeRateLimitError(w, retryAfter)
				return
			}
			http.Error(w, "Invalid password", http.StatusUnauthorized)
		}

		if req.Password == "" {
			recordPasswordFailure()
			return
		}

		matchedRole, ok, needsMigration := verifyBoardPassword(board, req.Password)
		if !ok {
			recordPasswordFailure()
			return
		}
		role = matchedRole

		if needsMigration {
			if err := migrateLegacyBoardPasswords(board, rawBoard); err != nil {
				log.Printf("Failed to migrate legacy board passwords for board %s: %v", board.ID, err)
			}
		}
	}

	guestID, newGuestToken, err := resolveOrIssueGuestIdentity(req.GuestID, req.GuestToken)
	if err != nil {
		if errors.Is(err, errGuestIdentityForbidden) {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		log.Printf("Failed to resolve guest identity: %v", err)
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	token, err := createSession(req.BoardID, role, guestID)
	if err != nil {
		if errors.Is(err, errBoardNotFound) {
			http.Error(w, "Board not found", http.StatusNotFound)
			return
		}
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	resp := map[string]string{
		"access_token": token,
		"role":         string(role),
		"guest_id":     guestID,
	}
	if newGuestToken != "" {
		resp["guest_token"] = newGuestToken
	}

	json.NewEncoder(w).Encode(resp)
}

// handleCreateInvite は招待トークンを生成する
func handleCreateInvite(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		BoardID     string `json:"board_id"`
		Role        Role   `json:"role"`
		AccessToken string `json:"access_token"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", http.StatusBadRequest)
		return
	}

	// 呼び出し元がeditorであることを確認
	board, err := getBoard(req.BoardID)
	if err != nil || board == nil {
		http.Error(w, "Board not found", http.StatusNotFound)
		return
	}

	callerRole, ok := resolveRole(req.BoardID, req.AccessToken, board)
	if !ok || callerRole != RoleEditor {
		http.Error(w, "Forbidden: only editors can create invite links", http.StatusForbidden)
		return
	}

	if req.Role != RoleEditor && req.Role != RoleViewer {
		req.Role = RoleViewer
	}

	token, err := createInvite(req.BoardID, req.Role)
	if err != nil {
		if errors.Is(err, errBoardNotFound) {
			http.Error(w, "Board not found", http.StatusNotFound)
			return
		}
		log.Printf("Failed to save invite: %v", err)
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	json.NewEncoder(w).Encode(map[string]string{
		"invite_token": token,
	})
}

// handleUseInvite は招待トークンを使ってセッションを発行する
func handleUseInvite(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		InviteToken string `json:"invite_token"`
		GuestID     string `json:"guest_id"`
		GuestToken  string `json:"guest_token"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", http.StatusBadRequest)
		return
	}

	inviteRateKey := rateLimitInviteIPKey(extractClientIP(r))
	allowed, retryAfter, err := consumeRateLimit(inviteRateKey, inviteUseIPLimit, inviteUseIPWindow)
	if err != nil {
		log.Printf("Failed to update invite use rate limit: %v", err)
		http.Error(w, "Service Unavailable", http.StatusServiceUnavailable)
		return
	}
	if !allowed {
		writeRateLimitError(w, retryAfter)
		return
	}

	key := fmt.Sprintf(inviteTokenKey, req.InviteToken)
	inviteData, err := rdb.Get(ctx, key).Result()
	if err == redis.Nil {
		http.Error(w, "Invalid or expired invite token", http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	var invite InviteToken
	if err := json.Unmarshal([]byte(inviteData), &invite); err != nil {
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	// ボード情報を取得
	board, err := getBoard(invite.BoardID)
	if err != nil || board == nil {
		http.Error(w, "Board not found", http.StatusNotFound)
		return
	}

	guestID, newGuestToken, err := resolveOrIssueGuestIdentity(req.GuestID, req.GuestToken)
	if err != nil {
		if errors.Is(err, errGuestIdentityForbidden) {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		log.Printf("Failed to resolve guest identity: %v", err)
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	// セッション発行
	token, err := createSession(invite.BoardID, invite.Role, guestID)
	if err != nil {
		if errors.Is(err, errBoardNotFound) {
			http.Error(w, "Board not found", http.StatusNotFound)
			return
		}
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	resp := map[string]interface{}{
		"access_token": token,
		"role":         string(invite.Role),
		"board":        toBoardPublic(board),
		"guest_id":     guestID,
	}
	if newGuestToken != "" {
		resp["guest_token"] = newGuestToken
	}

	json.NewEncoder(w).Encode(resp)
}

// handleDeleteBoard は作成者のみボードを削除できるようにする
func handleDeleteBoard(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		BoardId    string `json:"boardId"`
		OwnerToken string `json:"owner_token"`
	}

	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request", http.StatusBadRequest)
		return
	}

	if req.BoardId == "" || req.OwnerToken == "" {
		http.Error(w, "Board ID and owner token are required", http.StatusBadRequest)
		return
	}

	if err := deleteBoardAtomically(req.BoardId, req.OwnerToken, true); err != nil {
		switch {
		case errors.Is(err, errBoardNotFound):
			http.Error(w, "Board not found", http.StatusNotFound)
		case errors.Is(err, errForbidden):
			http.Error(w, "Forbidden: only the creator can delete this board", http.StatusForbidden)
		default:
			log.Printf("Failed to delete board atomically: %v", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		}
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	json.NewEncoder(w).Encode(map[string]string{"status": "deleted"})
}
