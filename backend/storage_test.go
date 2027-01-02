package main

import (
	"encoding/hex"
	"errors"
	"io"
	"math/big"
	"net/http"
	"regexp"
	"strings"
	"testing"
)

// TestResolveRole は公開・非公開を問わずSessionなしのロール解決を拒否することを確認する。
func TestResolveRole(t *testing.T) {
	tests := []struct {
		name        string
		board       *Board
		accessToken string
		wantRole    Role
		wantOK      bool
	}{
		{
			name:        "公開ボードも有効なSessionが必要",
			board:       &Board{ID: "public-board", Visibility: VisibilityPublic},
			accessToken: "",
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

// TestGenerateToken は要求バイト数に応じた長さと16進形式のトークン生成、負の長さ・乱数失敗のエラー伝播を確認する。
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
			got, err := generateToken(tt.length)
			if err != nil {
				t.Fatalf("generateToken(%d)が予期せず失敗: %v", tt.length, err)
			}
			if wantLength := tt.length * 2; len(got) != wantLength {
				t.Errorf("トークンの長さ = %d, want %d", len(got), wantLength)
			}
			if !hexadecimal.MatchString(got) {
				t.Errorf("トークンに16進数以外の文字が含まれる: %q", got)
			}
		})
	}

	t.Run("負の長さはエラーになる", func(t *testing.T) {
		got, err := generateToken(-1)
		if err == nil || got != "" {
			t.Fatalf("generateToken(-1) = (%q, %v), want empty string and error", got, err)
		}
	})

	t.Run("乱数生成失敗時はエラーを伝播する", func(t *testing.T) {
		wantErr := errors.New("rand failure")
		prev := randRead
		randRead = func([]byte) (int, error) {
			return 0, wantErr
		}
		t.Cleanup(func() { randRead = prev })

		got, err := generateToken(16)
		if !errors.Is(err, wantErr) || got != "" {
			t.Fatalf("generateToken(16) = (%q, %v), want error %v", got, err, wantErr)
		}
	})
}

// TestGeneratePassword は生成パスワードの長さと使用文字、乱数失敗時のエラー伝播を確認する。
func TestGeneratePassword(t *testing.T) {
	const allowed = "abcdefghjkmnpqrstuvwxyz23456789"
	allowedChars := regexp.MustCompile(`^[abcdefghjkmnpqrstuvwxyz23456789]{8}$`)

	got, err := generatePassword()
	if err != nil {
		t.Fatalf("generatePassword()が予期せず失敗: %v", err)
	}
	if len(got) != 8 {
		t.Errorf("パスワードの長さ = %d, want 8", len(got))
	}
	if !allowedChars.MatchString(got) {
		t.Errorf("パスワードに使用できない文字が含まれる: %q (許可文字: %s)", got, allowed)
	}

	t.Run("乱数生成失敗時はエラーを伝播する", func(t *testing.T) {
		wantErr := errors.New("randInt failure")
		prev := randInt
		randInt = func(io.Reader, *big.Int) (*big.Int, error) {
			return nil, wantErr
		}
		t.Cleanup(func() { randInt = prev })

		got, err := generatePassword()
		if !errors.Is(err, wantErr) || got != "" {
			t.Fatalf("generatePassword() = (%q, %v), want error %v", got, err, wantErr)
		}
	})
}

// TestHashOwnerToken は所有者トークンのSHA-256ハッシュが期待値と一致することを確認する。
func TestHashOwnerToken(t *testing.T) {
	const (
		token = "hello"
		want  = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
	)
	if got := hashOwnerToken(token); got != want {
		t.Errorf("hashOwnerToken(%q) = %q, want %q", token, got, want)
	}
}

// TestVerifyOwnerTokenRejectsEmpty は空の所有者トークンが有効と判定されないことを確認する。
func TestVerifyOwnerTokenRejectsEmpty(t *testing.T) {
	if verifyOwnerToken("unit-test-board", "") {
		t.Fatal("空の作成者トークンが受け入れられた")
	}
}

// TestPBKDF2SHA256Vectors は既知のテストベクトルでPBKDF2-HMAC-SHA256の計算結果が正しいことを確認する。
func TestPBKDF2SHA256Vectors(t *testing.T) {
	tests := []struct {
		name     string
		password string
		salt     string
		iter     int
		keyLen   int
		wantHex  string
	}{
		{
			name:     "iterations=1",
			password: "password",
			salt:     "salt",
			iter:     1,
			keyLen:   32,
			wantHex:  "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b",
		},
		{
			name:     "iterations=2",
			password: "password",
			salt:     "salt",
			iter:     2,
			keyLen:   32,
			wantHex:  "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43",
		},
		{
			name:     "iterations=4096",
			password: "password",
			salt:     "salt",
			iter:     4096,
			keyLen:   32,
			wantHex:  "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := hex.EncodeToString(pbkdf2SHA256([]byte(tt.password), []byte(tt.salt), tt.iter, tt.keyLen))
			if got != tt.wantHex {
				t.Errorf("pbkdf2SHA256() = %q, want %q", got, tt.wantHex)
			}
		})
	}
}

// TestHashAndVerifyPassword はソルト付きPBKDF2ハッシュの形式・一意性・検証成否を確認する。
func TestHashAndVerifyPassword(t *testing.T) {
	const password = "secret-password-123"
	hash1, err := hashPassword(password)
	if err != nil {
		t.Fatalf("hashPassword() failed: %v", err)
	}
	hash2, err := hashPassword(password)
	if err != nil {
		t.Fatalf("hashPassword() second call failed: %v", err)
	}

	if !strings.HasPrefix(hash1, "$pbkdf2-sha256$i=210000$") {
		t.Errorf("unexpected hash format: %q", hash1)
	}
	if strings.Contains(hash1, password) {
		t.Errorf("hash must not contain plaintext password: %q", hash1)
	}
	if hash1 == hash2 {
		t.Error("same password must produce distinct salted hashes")
	}
	if !verifyPasswordHash(password, hash1) {
		t.Error("verifyPasswordHash() returned false for valid password")
	}
	if verifyPasswordHash("wrong-password", hash1) {
		t.Error("verifyPasswordHash() returned true for wrong password")
	}
	for _, invalid := range []string{"", "plaintext", "$sha256$i=1$aa$bb", "$pbkdf2-sha256$i=0$aa$bb", "$pbkdf2-sha256$i=10$!!!$bb"} {
		if verifyPasswordHash(password, invalid) {
			t.Errorf("verifyPasswordHash() accepted invalid hash %q", invalid)
		}
	}
}

// TestVerifyBoardPassword はハッシュ化パスワードと旧平文パスワードのロール判定および移行フラグを確認する。
func TestVerifyBoardPassword(t *testing.T) {
	editHash, err := hashPassword("edit-pass")
	if err != nil {
		t.Fatalf("hashPassword(edit) failed: %v", err)
	}
	viewHash, err := hashPassword("view-pass")
	if err != nil {
		t.Fatalf("hashPassword(view) failed: %v", err)
	}

	hashedBoard := &Board{
		ID:               "hashed",
		EditPasswordHash: editHash,
		ViewPasswordHash: viewHash,
	}
	legacyBoard := &Board{
		ID:           "legacy",
		EditPassword: "legacy-edit",
		ViewPassword: "legacy-view",
	}

	tests := []struct {
		name          string
		board         *Board
		password      string
		wantRole      Role
		wantOK        bool
		wantMigration bool
	}{
		{name: "ハッシュ化Editor", board: hashedBoard, password: "edit-pass", wantRole: RoleEditor, wantOK: true, wantMigration: false},
		{name: "ハッシュ化Viewer", board: hashedBoard, password: "view-pass", wantRole: RoleViewer, wantOK: true, wantMigration: false},
		{name: "ハッシュ化パスワード不一致", board: hashedBoard, password: "wrong", wantRole: "", wantOK: false, wantMigration: false},
		{name: "旧平文Editor", board: legacyBoard, password: "legacy-edit", wantRole: RoleEditor, wantOK: true, wantMigration: true},
		{name: "旧平文Viewer", board: legacyBoard, password: "legacy-view", wantRole: RoleViewer, wantOK: true, wantMigration: true},
		{name: "空パスワード", board: hashedBoard, password: "", wantRole: "", wantOK: false, wantMigration: false},
		{name: "nilボード", board: nil, password: "edit-pass", wantRole: "", wantOK: false, wantMigration: false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			role, ok, needsMigration := verifyBoardPassword(tt.board, tt.password)
			if role != tt.wantRole || ok != tt.wantOK || needsMigration != tt.wantMigration {
				t.Errorf("verifyBoardPassword() = (%q, %t, %t), want (%q, %t, %t)",
					role, ok, needsMigration, tt.wantRole, tt.wantOK, tt.wantMigration)
			}
		})
	}
}

// TestExtractClientIP はTRUST_PROXYの設定に応じてX-Forwarded-Forの信頼可否が切り替わることを確認する。
func TestExtractClientIP(t *testing.T) {
	t.Run("TRUST_PROXY未設定ではX-Forwarded-Forを信頼しない", func(t *testing.T) {
		t.Setenv("TRUST_PROXY", "")
		req, _ := http.NewRequest(http.MethodPost, "/api/boards/join", nil)
		req.RemoteAddr = "192.0.2.10:12345"
		req.Header.Set("X-Forwarded-For", "203.0.113.50")

		if got := extractClientIP(req); got != "192.0.2.10" {
			t.Errorf("extractClientIP() = %q, want %q", got, "192.0.2.10")
		}
	})

	t.Run("TRUST_PROXY=trueでは先頭の有効なIPを採用する", func(t *testing.T) {
		t.Setenv("TRUST_PROXY", "true")
		req, _ := http.NewRequest(http.MethodPost, "/api/boards/join", nil)
		req.RemoteAddr = "10.0.0.1:12345"
		req.Header.Set("X-Forwarded-For", "invalid, 203.0.113.50, 198.51.100.7")

		if got := extractClientIP(req); got != "203.0.113.50" {
			t.Errorf("extractClientIP() = %q, want %q", got, "203.0.113.50")
		}
	})
}
