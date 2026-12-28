package agentcli

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// This deliberately uses the installed Codex CLI and its existing login.
// It is opt-in because model requests may consume subscription or API quota.
func TestLiveCodexResume(t *testing.T) {
	if os.Getenv("CLAWEN_LIVE_CODEX") != "1" {
		t.Skip("set CLAWEN_LIVE_CODEX=1 to test the authenticated CLI")
	}

	if _, err := exec.LookPath("codex"); err != nil {
		t.Skip("Codex CLI is not installed")
	}

	registry := NewRegistry()
	dir := t.TempDir()
	turn := func(prompt, previousID string) string {
		t.Helper()

		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()

		var sessionID string
		var answer strings.Builder

		err := registry.Run(ctx, Request{
			Provider: Codex, Prompt: prompt, WorkingDirectory: dir, SessionID: previousID,
		}, func(e Event) {
			switch e.Kind {
			case SessionStarted:
				sessionID = e.SessionID
			case TextDelta:
				answer.WriteString(e.Text)
			}
		})
		if err != nil {
			t.Fatalf("live Codex: %v", err)
		}

		if !sessionIDPattern.MatchString(sessionID) || strings.TrimSpace(answer.String()) != "CLAWEN_CLI_SMOKE" {
			t.Fatal("unexpected session or response")
		}

		return sessionID
	}

	first := turn("Remember the token CLAWEN_CLI_SMOKE. Reply exactly CLAWEN_CLI_SMOKE. Do not invoke tools.", "")
	resumed := turn("Reply exactly with the previously remembered token only. Do not invoke tools.", first)
	if resumed != first {
		t.Fatal("the follow-up did not resume the original CLI session")
	}
}
