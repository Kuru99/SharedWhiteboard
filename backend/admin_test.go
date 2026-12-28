package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestAuthorizeAdminRequest は管理者トークンの一致時だけ認証を許可することを確認する。
func TestAuthorizeAdminRequest(t *testing.T) {
	tests := []struct {
		name           string
		configured     string
		provided       string
		wantAuthorized bool
		wantStatus     int
	}{
		{name: "トークン一致", configured: "secret", provided: "secret", wantAuthorized: true, wantStatus: http.StatusOK},
		{name: "トークン不一致", configured: "secret", provided: "wrong", wantAuthorized: false, wantStatus: http.StatusUnauthorized},
		{name: "リクエスト側未指定", configured: "secret", provided: "", wantAuthorized: false, wantStatus: http.StatusUnauthorized},
		{name: "設定側未設定", configured: "", provided: "secret", wantAuthorized: false, wantStatus: http.StatusUnauthorized},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("ADMIN_DELETE_TOKEN", tt.configured)
			req := httptest.NewRequest(http.MethodPost, "/", nil)
			if tt.provided != "" {
				req.Header.Set("X-Admin-Token", tt.provided)
			}
			rec := httptest.NewRecorder()

			got := authorizeAdminRequest(rec, req)
			if got != tt.wantAuthorized {
				t.Errorf("認証結果 = %t, want %t", got, tt.wantAuthorized)
			}
			if rec.Code != tt.wantStatus {
				t.Errorf("ステータス = %d, want %d", rec.Code, tt.wantStatus)
			}
		})
	}
}

// TestAdminHandlersRejectMethodsAndUnauthorizedRequests は管理者ハンドラーが不正なHTTPメソッドと未認証要求を拒否することを確認する。
func TestAdminHandlersRejectMethodsAndUnauthorizedRequests(t *testing.T) {
	tests := []struct {
		name       string
		handler    http.HandlerFunc
		method     string
		wantStatus int
	}{
		{name: "削除のメソッド違反", handler: handleAdminDeleteBoard, method: http.MethodGet, wantStatus: http.StatusMethodNotAllowed},
		{name: "一覧のメソッド違反", handler: handleAdminListBoards, method: http.MethodGet, wantStatus: http.StatusMethodNotAllowed},
		{name: "削除の認証失敗", handler: handleAdminDeleteBoard, method: http.MethodPost, wantStatus: http.StatusUnauthorized},
		{name: "一覧の認証失敗", handler: handleAdminListBoards, method: http.MethodPost, wantStatus: http.StatusUnauthorized},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("ADMIN_DELETE_TOKEN", "configured-secret")
			req := httptest.NewRequest(tt.method, "/", nil)
			rec := httptest.NewRecorder()
			tt.handler(rec, req)

			if rec.Code != tt.wantStatus {
				t.Errorf("ステータス = %d, want %d", rec.Code, tt.wantStatus)
			}
		})
	}
}

// TestAdminDeleteBoardRejectsInvalidOrMissingData は削除要求の不正なJSONとボードID不足を拒否することを確認する。
func TestAdminDeleteBoardRejectsInvalidOrMissingData(t *testing.T) {
	tests := []struct {
		name string
		body string
	}{
		{name: "不正なJSON", body: `{"boardId":`},
		{name: "ID不足", body: `{}`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("ADMIN_DELETE_TOKEN", "configured-secret")
			req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(tt.body))
			req.Header.Set("X-Admin-Token", "configured-secret")
			rec := httptest.NewRecorder()
			handleAdminDeleteBoard(rec, req)

			if rec.Code != http.StatusBadRequest {
				t.Errorf("ステータス = %d, want %d", rec.Code, http.StatusBadRequest)
			}
		})
	}
}
