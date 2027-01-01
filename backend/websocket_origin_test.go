package main

import "testing"

func TestIsAllowedOrigin(t *testing.T) {
	tests := []struct {
		name              string
		configuredOrigins string
		origin            string
		want              bool
	}{
		{
			name:   "defaults to production origin",
			origin: "https://kuru99.github.io",
			want:   true,
		},
		{
			name:   "rejects other origin by default",
			origin: "http://127.0.0.1:5173",
			want:   false,
		},
		{
			name:              "allows an explicitly configured origin",
			configuredOrigins: "http://127.0.0.1:5173",
			origin:            "http://127.0.0.1:5173",
			want:              true,
		},
		{
			name:              "accepts a comma-separated exact allowlist",
			configuredOrigins: "https://kuru99.github.io, http://127.0.0.1:5173",
			origin:            "http://127.0.0.1:5173",
			want:              true,
		},
		{
			name:              "rejects an origin outside the configured allowlist",
			configuredOrigins: "http://127.0.0.1:5173",
			origin:            "https://example.com",
			want:              false,
		},
		{
			name:              "does not treat a wildcard as an allow-all entry",
			configuredOrigins: "*",
			origin:            "https://example.com",
			want:              false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("ALLOWED_ORIGINS", tt.configuredOrigins)
			if got := isAllowedOrigin(tt.origin); got != tt.want {
				t.Errorf("isAllowedOrigin(%q) = %t, want %t", tt.origin, got, tt.want)
			}
		})
	}
}
