package agentcli

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAuthStatusParsers(t *testing.T) {
	for _, tt := range []struct {
		name   string
		id     ProviderID
		code   int
		output string
		want   AuthStatus
	}{
		{"Codex signed in", Codex, 0, "Logged in using ChatGPT", AuthAuthenticated},
		{"Codex signed out", Codex, 1, "Not logged in", AuthUnauthenticated},
		{"Codex API key not validated", Codex, 0, "API key configured - sk-secret***12345", AuthNotChecked},
		{"Codex old key status not validated", Codex, 0, "Logged in using an API key", AuthNotChecked},
		{"Codex unsupported", Codex, 1, "unknown command", AuthNotChecked},
		{"Codex positive failure inconsistent", Codex, 1, "Logged in using ChatGPT", AuthNotChecked},
		{"Claude signed in", Claude, 0, `{"loggedIn":true,"authMethod":"claude.ai","email":"private@example.test"}`, AuthAuthenticated},
		{"Claude signed out", Claude, 1, `{"loggedIn":false,"authMethod":"none"}`, AuthUnauthenticated},
		{"Claude API key not validated", Claude, 0, `{"loggedIn":true,"authMethod":"api_key"}`, AuthNotChecked},
		{"Claude malformed", Claude, 1, "unknown command", AuthNotChecked},
		{"Claude missing field", Claude, 0, `{"authMethod":"claude.ai"}`, AuthNotChecked},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var got AuthStatus
			switch tt.id {
			case Codex:
				got = codexAuthStatus(tt.code, []byte(tt.output))
			case Claude:
				got = claudeAuthStatus(tt.code, []byte(tt.output))
			}

			if got != tt.want {
				t.Fatalf("auth status: got %q, want %q", got, tt.want)
			}
		})
	}
}

func TestAuthenticationExplicitLocalStatusOnlyAndDisabled(t *testing.T) {
	r := fakeRegistry(t, Codex, `
test "$#" -eq 2
test "$1" = login
test "$2" = status
printf called > auth-called
printf '%s\n' 'Logged in using ChatGPT' >&2
`)
	path, err := r.lookPath("codex")
	if err != nil {
		t.Fatal(err)
	}

	marker := filepath.Join(filepath.Dir(path), "auth-called")

	if settings := r.ListSettings(); !settings[0].Installed || settings[0].AuthStatus != AuthNotChecked {
		t.Fatalf("detection is not a login check: %+v", settings)
	}

	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("listing settings invoked CLI")
	}

	setting, err := r.CheckAuthentication(context.Background(), Codex)
	if err != nil || setting.AuthStatus != AuthAuthenticated {
		t.Fatalf("explicit status: %+v %v", setting, err)
	}

	if _, err := os.Stat(marker); err != nil {
		t.Fatal("explicit status did not invoke CLI:", err)
	}

	if r.Providers()[0].AuthStatus != AuthAuthenticated {
		t.Fatal("local auth status not reflected in provider info")
	}

	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}

	if _, err := r.Configure(ProviderConfig{ID: Codex, Enabled: false}); err != nil {
		t.Fatal(err)
	}

	setting, err = r.CheckAuthentication(context.Background(), Codex)
	if err != nil || setting.Enabled || setting.AuthStatus != AuthNotChecked {
		t.Fatalf("disabled status: %+v %v", setting, err)
	}

	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("disabled provider invoked CLI")
	}

	if _, err := r.Configure(ProviderConfig{ID: Codex, Enabled: true}); err != nil {
		t.Fatal(err)
	}

	if r.ListSettings()[0].AuthStatus != AuthNotChecked {
		t.Fatal("configuration change retained stale authentication")
	}
}

func TestAuthenticationTimeoutAndReplacement(t *testing.T) {
	r := fakeRegistry(t, Codex, `/bin/sleep 30`)
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()

	setting, err := r.CheckAuthentication(ctx, Codex)
	if err != nil || setting.AuthStatus != AuthNotChecked {
		t.Fatalf("timeout: %+v %v", setting, err)
	}

	r = fakeRegistry(t, Codex, `printf '%s\n' 'Logged in using ChatGPT' >&2`)
	setting, err = r.CheckAuthentication(context.Background(), Codex)
	if err != nil || setting.AuthStatus != AuthAuthenticated {
		t.Fatalf("auth fixture: %+v %v", setting, err)
	}

	path, err := r.lookPath("codex")
	if err != nil {
		t.Fatal(err)
	}

	if err := os.WriteFile(path, []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
		t.Fatal(err)
	}

	if r.ListSettings()[0].AuthStatus != AuthNotChecked {
		t.Fatal("replaced executable retained stale status")
	}
}

func TestClaudeCheckRedactsOutputAndBoundsCapture(t *testing.T) {
	r := fakeRegistry(t, Claude, `
test "$#" -eq 2
test "$1" = auth
test "$2" = status
printf '%s\n' '{"loggedIn":true,"authMethod":"claude.ai","email":"private@example.test"}'
`)

	setting, err := r.CheckAuthentication(context.Background(), Claude)
	if err != nil || setting.AuthStatus != AuthAuthenticated {
		t.Fatalf("Claude status: %+v %v", setting, err)
	}

	data, err := json.Marshal(setting)
	if err != nil {
		t.Fatal(err)
	}

	if strings.Contains(string(data), "private@example.test") {
		t.Fatal("auth output leaked")
	}

	var out authOutput
	_, _ = out.Write([]byte(strings.Repeat("x", maxAuthOutput+100)))
	if !out.truncated || len(out.Bytes()) != maxAuthOutput {
		t.Fatal("auth output was not bounded")
	}
}
