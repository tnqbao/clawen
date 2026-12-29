package main

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/terminal"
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
prompt="$(/bin/cat | /usr/bin/tail -n 1)"
case "$*" in
  *"exec --color never resume"*"550e8400-e29b-41d4-a716-446655440000"*)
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

	binding := &Runtime{service: service, pickedWorkspaces: map[string]struct{}{workspace: {}}}

	providers, err := binding.ListProviders()
	if err != nil || len(providers) != 2 || providers[0].ID != "codex" ||
		!providers[0].Installed || providers[1].Installed {
		t.Fatalf("provider detection: %+v, %v", providers, err)
	}

	agent, err := binding.CreateAgent(chatstore.AgentInput{Name: "Fixture", Avatar: "black", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}

	session, err := binding.CreateSession(chatstore.SessionInput{
		AgentID: agent.ID, Provider: "codex", WorkingDir: workspace, Title: "Fixture",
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

func TestTerminalBindingRequiresPickedWorkspace(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("native PTY lifecycle test on Linux")
	}

	events := make(chan terminal.Event, 64)
	manager := terminal.NewManager(func(event terminal.Event) { events <- event })
	defer manager.Shutdown()

	dir := t.TempDir()
	binding := &Runtime{terminals: manager, pickedWorkspaces: map[string]struct{}{}}
	if _, err := binding.OpenTerminal(dir, 80, 24); !errors.Is(err, errTerminalWorkspace) {
		t.Fatalf("unselected directory accepted: %v", err)
	}

	// The native picker stores its canonical selection before opening a PTY.
	workspace, err := agentruntime.Workspace(dir)
	if err != nil {
		t.Fatal(err)
	}

	binding.pickedWorkspaces[workspace] = struct{}{}
	session, err := binding.OpenTerminal(workspace, 80, 24)
	if err != nil {
		t.Fatal(err)
	}

	if err := binding.WriteTerminal(session.ID, "printf 'TERM_%s\\n' READY\n"); err != nil {
		t.Fatal(err)
	}

	waitTerminalOutput(t, events, session.ID, "TERM_READY")

	if err := binding.ResizeTerminal(session.ID, 104, 36); err != nil {
		t.Fatal(err)
	}

	if err := binding.WriteTerminal(session.ID, "stty size\n"); err != nil {
		t.Fatal(err)
	}

	waitTerminalOutput(t, events, session.ID, "36 104")

	if err := binding.CloseTerminal(session.ID); err != nil {
		t.Fatal(err)
	}

	binding.shutdown(context.Background())
	if _, err := binding.OpenTerminal(workspace, 80, 24); !errors.Is(err, errRuntimeUnavailable) {
		t.Fatalf("terminal opened after shutdown: %v", err)
	}
}

func waitTerminalOutput(t *testing.T, events <-chan terminal.Event, id, expected string) {
	t.Helper()

	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()

	var output strings.Builder

	for {
		select {
		case event := <-events:
			if event.ID != id || event.Kind != "output" {
				continue
			}

			data, err := base64.StdEncoding.DecodeString(event.Data)
			if err != nil {
				t.Fatal(err)
			}

			output.Write(data)
			if strings.Contains(output.String(), expected) {
				return
			}
		case <-timer.C:
			t.Fatalf("terminal output missing %q", expected)
		}
	}
}
