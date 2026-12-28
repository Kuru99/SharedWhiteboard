package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestCORSMiddleware はCORSヘッダーとOPTIONS時の処理、通常要求のハンドラー呼び出しを確認する。
func TestCORSMiddleware(t *testing.T) {
	tests := []struct {
		name          string
		method        string
		wantStatus    int
		wantNextCalls int
	}{
		{name: "OPTIONSは次のhandlerを呼ばない", method: http.MethodOptions, wantStatus: http.StatusOK, wantNextCalls: 0},
		{name: "通常の要求は次のhandlerを呼ぶ", method: http.MethodGet, wantStatus: http.StatusNoContent, wantNextCalls: 1},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			nextCalls := 0
			handler := corsMiddleware(func(w http.ResponseWriter, r *http.Request) {
				nextCalls++
				w.WriteHeader(http.StatusNoContent)
			})
			req := httptest.NewRequest(tt.method, "/", nil)
			rec := httptest.NewRecorder()

			handler(rec, req)

			if rec.Code != tt.wantStatus {
				t.Errorf("ステータス = %d, want %d", rec.Code, tt.wantStatus)
			}
			if nextCalls != tt.wantNextCalls {
				t.Errorf("次のhandlerの呼び出し回数 = %d, want %d", nextCalls, tt.wantNextCalls)
			}
			if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
				t.Errorf("Allow-Origin = %q, want %q", got, "*")
			}
			if got := rec.Header().Get("Access-Control-Allow-Methods"); got != "GET, POST, OPTIONS" {
				t.Errorf("Allow-Methods = %q, want %q", got, "GET, POST, OPTIONS")
			}
			if got := rec.Header().Get("Access-Control-Allow-Headers"); got != "Content-Type, X-Admin-Token" {
				t.Errorf("Allow-Headers = %q, want %q", got, "Content-Type, X-Admin-Token")
			}
		})
	}
}

// TestGetEnv は環境変数の値と未設定時の既定値を返すことを確認する。
func TestGetEnv(t *testing.T) {
	tests := []struct {
		name         string
		value        string
		defaultValue string
		want         string
	}{
		{name: "設定値を返す", value: "configured", defaultValue: "fallback", want: "configured"},
		{name: "未設定なら既定値を返す", value: "", defaultValue: "fallback", want: "fallback"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("UNIT_TEST_GET_ENV", tt.value)
			if got := getEnv("UNIT_TEST_GET_ENV", tt.defaultValue); got != tt.want {
				t.Errorf("getEnv() = %q, want %q", got, tt.want)
			}
		})
	}
}
