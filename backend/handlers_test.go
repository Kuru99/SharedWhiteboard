package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAPIHandlersRejectUnsupportedMethods(t *testing.T) {
	tests := []struct {
		name    string
		handler http.HandlerFunc
	}{
		{name: "ボード作成", handler: handleCreateBoard},
		{name: "ボード参加", handler: handleJoinBoard},
		{name: "招待作成", handler: handleCreateInvite},
		{name: "招待使用", handler: handleUseInvite},
		{name: "ボード削除", handler: handleDeleteBoard},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			rec := httptest.NewRecorder()
			tt.handler(rec, req)

			if rec.Code != http.StatusMethodNotAllowed {
				t.Errorf("ステータス = %d, want %d", rec.Code, http.StatusMethodNotAllowed)
			}
		})
	}
}

func TestAPIHandlersRejectInvalidJSON(t *testing.T) {
	tests := []struct {
		name    string
		handler http.HandlerFunc
	}{
		{name: "ボード作成", handler: handleCreateBoard},
		{name: "ボード参加", handler: handleJoinBoard},
		{name: "招待作成", handler: handleCreateInvite},
		{name: "招待使用", handler: handleUseInvite},
		{name: "ボード削除", handler: handleDeleteBoard},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"broken":`))
			rec := httptest.NewRecorder()
			tt.handler(rec, req)

			if rec.Code != http.StatusBadRequest {
				t.Errorf("ステータス = %d, want %d", rec.Code, http.StatusBadRequest)
			}
		})
	}
}

func TestAPIHandlersRejectMissingRequiredFields(t *testing.T) {
	tests := []struct {
		name    string
		method  string
		target  string
		body    string
		handler http.HandlerFunc
	}{
		{
			name:    "ボード情報のboardId不足",
			method:  http.MethodGet,
			target:  "/api/boards/info",
			handler: handleBoardInfo,
		},
		{
			name:    "ボード削除の必須項目不足",
			method:  http.MethodPost,
			target:  "/api/boards/delete",
			body:    `{}`,
			handler: handleDeleteBoard,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(tt.method, tt.target, strings.NewReader(tt.body))
			rec := httptest.NewRecorder()
			tt.handler(rec, req)

			if rec.Code != http.StatusBadRequest {
				t.Errorf("ステータス = %d, want %d", rec.Code, http.StatusBadRequest)
			}
		})
	}
}
