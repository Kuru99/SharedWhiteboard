package main

import (
	"errors"
	"io"
	"math/big"
	"regexp"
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
