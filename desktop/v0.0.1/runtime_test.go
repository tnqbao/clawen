package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
)

const fakeProviderSession = "550e8400-e29b-41d4-a716-446655440000"

func TestRuntimeBindingWithFakeCLI(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX CLI fixture")
	}

	cliDir := t.TempDir()
	t.Setenv("PATH", cliDir)

	fixture := `#!/bin/sh
set -eu
prompt="$(/bin/cat)"
case "$*" in
  *"exec resume"*"550e8400-e29b-41d4-a716-446655440000"*)
    test "$prompt" = 'follow-up'
    ;;
  *"exec"*"--json"*)
    test "$prompt" = 'hello'
    ;;
  *) exit 8 ;;
esac
test -f marker.txt
printf '%s\n' '{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}'
printf '%s\n' '{"type":"item.updated","item":{"id":"message1","type":"agent_message","text":"fixture"}}'
printf '%s\n' '{"type":"item.completed","item":{"id":"message1","type":"agent_message","text":"fixture response"}}'
printf '%s\n' '{"type":"turn.completed"}'
`

	if err := os.WriteFile(filepath.Join(cliDir, "codex"), []byte(fixture), 0700); err != nil {
		t.Fatal(err)
	}

	workspace := t.TempDir()
	if err := os.WriteFile(filepath.Join(workspace, "marker.txt"), nil, 0600); err != nil {
		t.Fatal(err)
	}

	database := filepath.Join(t.TempDir(), "sessions.sqlite3")
	store, err := chatstore.Open(context.Background(), database)
	if err != nil {
		t.Fatal(err)
	}

	events := make(chan agentruntime.Event, 16)
	service, err := agentruntime.New(store, agentcli.NewRegistry(), func(event agentruntime.Event) {
		events <- event
	})
	if err != nil {
		store.Close()
		t.Fatal(err)
	}
	defer service.Close()

	binding := &Runtime{service: service}

	providers, err := binding.ListProviders()
	if err != nil || len(providers) != 2 || providers[0].ID != "codex" ||
		!providers[0].Installed || providers[1].Installed {
		t.Fatalf("provider detection: %+v, %v", providers, err)
	}

	session, err := binding.CreateSession(chatstore.SessionInput{
		AgentID: "black", Provider: "codex", WorkingDir: workspace, Title: "Fixture",
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, prompt := range []string{"hello", "follow-up"} {
		turn, err := binding.Send(session.ID, prompt)
		if err != nil {
			t.Fatal(err)
		}

		assertBindingTurn(t, events, turn)
	}

	history, err := binding.ListMessages(session.ID)
	if err != nil || len(history) != 4 || history[1].Content != "fixture response" ||
		history[3].Content != "fixture response" {
		t.Fatalf("binding history: %+v, %v", history, err)
	}

	sessions, err := binding.ListSessions("")
	if err != nil || len(sessions) != 1 || sessions[0].Status != chatstore.StatusCompleted ||
		sessions[0].ProviderSessionID != fakeProviderSession {
		t.Fatalf("binding session: %+v, %v", sessions, err)
	}

	binding.shutdown(context.Background())

	reopened, err := chatstore.Open(context.Background(), database)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()

	saved, err := reopened.ListMessages(context.Background(), session.ID)
	if err != nil || len(saved) != 4 || saved[3].Content != "fixture response" {
		t.Fatalf("reopen history: %+v, %v", saved, err)
	}
}

func assertBindingTurn(t *testing.T, events <-chan agentruntime.Event, turn chatstore.Turn) {
	t.Helper()

	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()

	var streamed string
	for {
		select {
		case event := <-events:
			if event.TurnID != turn.ID {
				t.Fatalf("unexpected event: %+v", event)
			}

			switch event.Kind {
			case agentruntime.EventDelta:
				streamed += event.Delta
			case agentruntime.EventStatus:
				if event.Status == chatstore.StatusRunning {
					continue
				}

				if event.Status != chatstore.StatusCompleted || streamed != "fixture response" {
					t.Fatalf("terminal event: %+v; streamed=%q", event, streamed)
				}

				return
			case agentruntime.EventError:
				t.Fatalf("binding event error: %+v", event)
			}
		case <-timer.C:
			t.Fatal("CLI fixture did not finish")
		}
	}
}
