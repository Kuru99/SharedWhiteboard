package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/go-redis/redis/v8"
)

var (
	ctx = context.Background()
	rdb *redis.Client

	// Redisのキー名パターン
	boardsIndexKey               = "whiteboard-boards"             // パブリックボードのリスト
	allBoardsKey                 = "whiteboard-boards-all"         // 全ボード（パブリック+プライベート）
	boardStateKey                = "whiteboard-state:%s"           // ボードの描画状態（%sはboardId）
	boardMetaKey                 = "whiteboard-board:%s"           // ボードのメタデータ（%sはboardId）
	boardUndoGenerationKey       = "whiteboard-undo-generation:%s" // Undo履歴の世代（%sはboardId）
	boardUndoIndexKey            = "whiteboard-undo-index:%s"      // Undo履歴キー一覧（%sはboardId）
	boardUndoHistoryPrefix       = "whiteboard-undo:"
	boardUndoHistoryKey          = boardUndoHistoryPrefix + "%s:%s"    // 世代別Undo履歴ハッシュ（boardId, generation）
	boardUndoLegacyHistoryKey    = boardUndoHistoryPrefix + "%s:%s:%s" // 旧形式Undo履歴（boardId, generation, guestId）
	boardUndoLegacyCleanupKey    = "whiteboard-undo-legacy-cleanup:%s"
	boardUndoLegacyCleanupPrefix = "whiteboard-undo-legacy-cleanup:"
	boardUndoHistoryTTL          = 24 * time.Hour
	sessionKey                   = "whiteboard-session:%s"  // アクセスセッション（%sはtoken）
	boardSessionsKey             = "whiteboard-sessions:%s" // ボードに紐づくセッショントークン（%sはboardId）
	inviteTokenKey               = "whiteboard-invite:%s"   // 招待トークン（%sはtoken）
	boardInvitesKey              = "whiteboard-invites:%s"  // ボードに紐づく招待トークン（%sはboardId）
	ownerTokenKey                = "whiteboard-owner:%s"    // 作成者トークンのハッシュ（%sはboardId）
	guestTokenKey                = "whiteboard-guest:%s"    // ゲストトークンのハッシュ（%sはguestId）
	guestTokenTTL                = 90 * 24 * time.Hour      // Guest Tokenの有効期限（認証成功時に延長）
	rateLimitKeyPrefix           = "whiteboard-ratelimit:"  // 入室APIレート制限キーの接頭辞
	channelName                  = "whiteboard-draw"
	boardDeletedChannelName      = "whiteboard-board-deleted"
)

func main() {
	var err error
	rdb, err = newRedisClient()
	if err != nil {
		log.Fatalf("Redis client initialization failed: %v", err)
	}

	if err := rdb.Ping(ctx).Err(); err != nil {
		log.Fatalf("Redis ping failed: %v", err)
	}

	// Redisからのメッセージを待機するGoroutine
	go handleRedisPubSub()

	// CORSミドルウェアでラップされたハンドラー
	http.HandleFunc("/api/boards", corsMiddleware(handleGetBoards))
	http.HandleFunc("/api/boards/mine", corsMiddleware(handleGetMyBoards))
	http.HandleFunc("/api/boards/create", corsMiddleware(handleCreateBoard))
	http.HandleFunc("/api/boards/delete", corsMiddleware(handleDeleteBoard))
	http.HandleFunc("/api/boards/join", corsMiddleware(handleJoinBoard))
	http.HandleFunc("/api/boards/info", corsMiddleware(handleBoardInfo))
	http.HandleFunc("/api/boards/invite/create", corsMiddleware(handleCreateInvite))
	http.HandleFunc("/api/boards/invite/use", corsMiddleware(handleUseInvite))
	http.HandleFunc("/api/admin/boards/delete", corsMiddleware(handleAdminDeleteBoard))
	http.HandleFunc("/api/admin/boards", corsMiddleware(handleAdminListBoards))

	// WebSocket接続のエンドポイント
	http.HandleFunc("/ws", handleConnections)

	port := getEnv("PORT", "8000")
	fmt.Printf("Server started on :%s\n", port)
	err = http.ListenAndServe(":"+port, nil)
	if err != nil {
		log.Fatal("ListenAndServe: ", err)
	}
}

func newRedisClient() (*redis.Client, error) {
	var redisOpts *redis.Options
	if redisURL := os.Getenv("REDIS_URL"); redisURL != "" {
		opt, err := redis.ParseURL(redisURL)
		if err != nil {
			return nil, fmt.Errorf("invalid REDIS_URL: %w", err)
		}
		redisOpts = opt
	} else {
		redisOpts = &redis.Options{
			Addr:     fmt.Sprintf("%s:%s", getEnv("REDIS_HOST", "localhost"), getEnv("REDIS_PORT", "6379")),
			Password: getEnv("REDIS_PASSWORD", ""),
		}
	}
	return redis.NewClient(redisOpts), nil
}

// corsMiddleware はCORSヘッダーを追加するミドルウェア
func corsMiddleware(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Admin-Token, X-Access-Token, X-Owner-Token, Authorization")

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusOK)
			return
		}

		next(w, r)
	}
}

func getEnv(key, defaultValue string) string {
	if val := os.Getenv(key); val != "" {
		return val
	}
	return defaultValue
}
