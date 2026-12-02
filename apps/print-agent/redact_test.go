package main

import (
	"strings"
	"testing"
)

func TestRedactURL(t *testing.T) {
	tests := []struct {
		name     string
		input    string
		want     string
		contains string
		excludes string
	}{
		{
			name:     "masks the token and keeps the branch readable",
			input:    "wss://example.test/ws/print?branch=B1&token=super-secret",
			contains: "branch=B1",
			excludes: "super-secret",
		},
		{
			name:     "masks a token that is the only parameter",
			input:    "wss://example.test/ws/print?token=super-secret",
			excludes: "super-secret",
		},
		{
			name:     "leaves a url without a token untouched",
			input:    "wss://example.test/ws/print?branch=B1",
			want:     "wss://example.test/ws/print?branch=B1",
		},
		{
			name:     "handles an unparseable url",
			input:    "://not a url",
			want:     "<unparseable url>",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := redactURL(test.input)

			if test.want != "" && got != test.want {
				t.Fatalf("redactURL(%q) = %q, want %q", test.input, got, test.want)
			}
			if test.contains != "" && !strings.Contains(got, test.contains) {
				t.Errorf("redactURL(%q) = %q, want it to contain %q", test.input, got, test.contains)
			}
			if test.excludes != "" && strings.Contains(got, test.excludes) {
				t.Errorf("redactURL(%q) = %q, still contains %q", test.input, got, test.excludes)
			}
		})
	}
}

func TestRedactSecret(t *testing.T) {
	const secret = "branch-token-value"

	tests := []struct {
		name  string
		input string
		want  string
	}{
		{
			name:  "removes the secret from a dial error",
			input: `dial wss://example.test/ws/print?branch=B1&token=branch-token-value: bad handshake`,
			want:  `dial wss://example.test/ws/print?branch=B1&token=REDACTED: bad handshake`,
		},
		{
			name:  "removes every occurrence",
			input: "branch-token-value and again branch-token-value",
			want:  "REDACTED and again REDACTED",
		},
		{
			name:  "leaves an unrelated message untouched",
			input: "connection reset by peer",
			want:  "connection reset by peer",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := redactSecret(test.input, secret); got != test.want {
				t.Fatalf("redactSecret(%q) = %q, want %q", test.input, got, test.want)
			}
		})
	}

	t.Run("empty secret is a no-op", func(t *testing.T) {
		if got := redactSecret("nothing to do", ""); got != "nothing to do" {
			t.Fatalf("redactSecret with empty secret changed the message: %q", got)
		}
	})
}
