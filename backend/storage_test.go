package main

import (
	"regexp"
	"testing"
)

// TestResolveRole は公開ボードをEditorとして扱い、非公開ボードの空トークンを拒否することを確認する。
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

// TestGenerateToken は要求バイト数に応じた長さと16進形式のトークンが生成されることを確認する。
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

// TestGeneratePassword は生成パスワードの長さと使用文字を確認する。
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
