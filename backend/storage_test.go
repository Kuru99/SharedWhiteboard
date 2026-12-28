package main

import (
	"encoding/json"
	"fmt"
	"regexp"
	"testing"
	"time"
)

func TestGetBoard(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-get-board"
	got, err := getBoard(boardID)
	if err != nil {
		t.Fatalf("存在しないボードの取得に失敗: %v", err)
	}
	if got != nil {
		t.Fatalf("存在しないボード = %+v, want nil", got)
	}

	want := &Board{
		ID:         boardID,
		Title:      "テストボード",
		Visibility: VisibilityPrivate,
		OwnerID:    "owner-1",
		CreatedAt:  time.Now().UTC(),
		UpdatedAt:  time.Now().UTC(),
	}
	data, err := json.Marshal(want)
	if err != nil {
		t.Fatalf("テスト用ボードのJSON化に失敗: %v", err)
	}
	if err := rdb.Set(ctx, fmt.Sprintf(boardMetaKey, boardID), data, 0).Err(); err != nil {
		t.Fatalf("テスト用ボードの保存に失敗: %v", err)
	}

	got, err = getBoard(boardID)
	if err != nil {
		t.Fatalf("保存したボードの取得に失敗: %v", err)
	}
	if got == nil || *got != *want {
		t.Fatalf("取得したボード = %+v, want %+v", got, want)
	}
}

func TestCreateSession(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-create-session"
		guestID = "guest-1"
	)
	token, err := createSession(boardID, RoleViewer, guestID)
	if err != nil {
		t.Fatalf("セッションの作成に失敗: %v", err)
	}

	data, err := rdb.Get(ctx, fmt.Sprintf(sessionKey, token)).Bytes()
	if err != nil {
		t.Fatalf("Redisからセッションを取得できません: %v", err)
	}
	var got Session
	if err := json.Unmarshal(data, &got); err != nil {
		t.Fatalf("保存されたセッションのJSON解析に失敗: %v", err)
	}
	if got.BoardID != boardID || got.Role != RoleViewer || got.GuestID != guestID || got.CreatedAt.IsZero() {
		t.Errorf("保存されたセッション = %+v, want board=%q role=%q guest=%q", got, boardID, RoleViewer, guestID)
	}
}

func TestResolveRoleWithRedis(t *testing.T) {
	setupTestRedis(t)

	const boardID = "storage-resolve-role"
	validToken, err := createSession(boardID, RoleViewer, "guest-1")
	if err != nil {
		t.Fatalf("有効なセッションの作成に失敗: %v", err)
	}
	otherBoardToken, err := createSession("another-board", RoleEditor, "guest-2")
	if err != nil {
		t.Fatalf("別ボード用セッションの作成に失敗: %v", err)
	}

	board := &Board{ID: boardID, Visibility: VisibilityPrivate}
	tests := []struct {
		name        string
		accessToken string
		wantRole    Role
		wantOK      bool
	}{
		{name: "有効なセッション", accessToken: validToken, wantRole: RoleViewer, wantOK: true},
		{name: "別ボードのセッション", accessToken: otherBoardToken},
		{name: "存在しないトークン", accessToken: "missing-token"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gotRole, gotOK := resolveRole(boardID, tt.accessToken, board)
			if gotRole != tt.wantRole || gotOK != tt.wantOK {
				t.Errorf("resolveRole() = (%q, %t), want (%q, %t)",
					gotRole, gotOK, tt.wantRole, tt.wantOK)
			}
		})
	}
}

func TestOwnerTokenWithRedis(t *testing.T) {
	setupTestRedis(t)

	const (
		boardID = "storage-owner-token"
		token   = "owner-secret"
	)
	if err := saveOwnerToken(boardID, token); err != nil {
		t.Fatalf("作成者トークンの保存に失敗: %v", err)
	}

	tests := []struct {
		name  string
		token string
		want  bool
	}{
		{name: "正しいトークン", token: token, want: true},
		{name: "間違ったトークン", token: "wrong-token"},
		{name: "空のトークン"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := verifyOwnerToken(boardID, tt.token); got != tt.want {
				t.Errorf("verifyOwnerToken(%q) = %t, want %t", tt.token, got, tt.want)
			}
		})
	}
}

func TestResolveRole(t *testing.T) {
	tests := []struct {
		name        string
		board       *Board
		accessToken string
		wantRole    Role
		wantOK      bool
	}{
		{
			name:        "公開ボードはeditor",
			board:       &Board{ID: "public-board", Visibility: VisibilityPublic},
			accessToken: "",
			wantRole:    RoleEditor,
			wantOK:      true,
		},
		{
			name:        "非公開ボードは空トークンを拒否",
			board:       &Board{ID: "private-board", Visibility: VisibilityPrivate},
			accessToken: "",
			wantRole:    "",
			wantOK:      false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gotRole, gotOK := resolveRole(tt.board.ID, tt.accessToken, tt.board)
			if gotRole != tt.wantRole || gotOK != tt.wantOK {
				t.Errorf("resolveRole() = (%q, %t), want (%q, %t)",
					gotRole, gotOK, tt.wantRole, tt.wantOK)
			}
		})
	}
}

func TestGenerateToken(t *testing.T) {
	tests := []struct {
		name   string
		length int
	}{
		{name: "ゼロバイト", length: 0},
		{name: "1バイト", length: 1},
		{name: "16バイト", length: 16},
	}
	hexadecimal := regexp.MustCompile(`^[0-9a-f]*$`)

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := generateToken(tt.length)
			if wantLength := tt.length * 2; len(got) != wantLength {
				t.Errorf("トークンの長さ = %d, want %d", len(got), wantLength)
			}
			if !hexadecimal.MatchString(got) {
				t.Errorf("トークンに16進数以外の文字が含まれる: %q", got)
			}
		})
	}
}

func TestGeneratePassword(t *testing.T) {
	const allowed = "abcdefghjkmnpqrstuvwxyz23456789"
	allowedChars := regexp.MustCompile(`^[abcdefghjkmnpqrstuvwxyz23456789]{8}$`)

	got := generatePassword()
	if len(got) != 8 {
		t.Errorf("パスワードの長さ = %d, want 8", len(got))
	}
	if !allowedChars.MatchString(got) {
		t.Errorf("パスワードに使用できない文字が含まれる: %q (許可文字: %s)", got, allowed)
	}
}

func TestHashOwnerToken(t *testing.T) {
	const (
		token = "hello"
		want  = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
	)
	if got := hashOwnerToken(token); got != want {
		t.Errorf("hashOwnerToken(%q) = %q, want %q", token, got, want)
	}
}

func TestVerifyOwnerTokenRejectsEmpty(t *testing.T) {
	if verifyOwnerToken("unit-test-board", "") {
		t.Fatal("空の作成者トークンが受け入れられた")
	}
}
