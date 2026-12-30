package agentruntime

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/toolaction"
)

func TestToolActivityIsolatedTurnsCancellationAndHistory(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX CLI fixture")
	}

	cliDir := t.TempDir()
	t.Setenv("PATH", cliDir)

	fixture := `#!/bin/sh
set -eu
prompt="$(/bin/cat | /usr/bin/tail -n 1)"
case "$prompt" in
hold)
  printf '%s\n' '{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}'
  printf '%s\n' '{"type":"item.started","item":{"id":"same-private-secret","type":"command_execution","status":"in_progress","command":"ls private-secret"}}'
  /bin/sleep 30
  ;;
finish)
  printf '%s\n' '{"type":"thread.started","thread_id":"660e8400-e29b-41d4-a716-446655440000"}'
  printf '%s\n' '{"type":"item.started","item":{"id":"same-private-secret","type":"command_execution","status":"in_progress","command":"git diff private-secret"}}'
  printf '%s\n' '{"type":"item.updated","item":{"id":"same-private-secret","type":"command_execution","status":"in_progress","aggregated_output":"private-secret"}}'
  printf '%s\n' '{"type":"item.completed","item":{"id":"same-private-secret","type":"command_execution","status":"completed","exit_code":0}}'
  printf '%s\n' '{"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"Response"}}'
  printf '%s\n' '{"type":"turn.completed"}'
  ;;
text-only)
  printf '%s\n' '{"type":"thread.started","thread_id":"660e8400-e29b-41d4-a716-446655440000"}'
  printf '%s\n' '{"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"Text only"}}'
  printf '%s\n' '{"type":"turn.completed"}'
  ;;
*) exit 9 ;;
esac
`

	if err := os.WriteFile(filepath.Join(cliDir, "codex"), []byte(fixture), 0700); err != nil {
		t.Fatal(err)
	}

	path := filepath.Join(t.TempDir(), "sessions.sqlite3")
	store := openStore(t, path)
	events := make(chan Event, 64)
	service := newService(t, store, agentcli.NewRegistry(), func(event Event) { events <- event })
	first := createSession(t, service, "black", t.TempDir())
	second := createSession(t, service, "orange", t.TempDir())

	firstTurn, err := service.Send(first.ID, "hold")
	if err != nil {
		t.Fatal(err)
	}

	var captured []Event
	wait := func(predicate func(Event) bool) {
		t.Helper()

		timer := time.NewTimer(5 * time.Second)
		defer timer.Stop()

		for {
			select {
			case event := <-events:
				captured = append(captured, event)
				if predicate(event) {
					return
				}
			case <-timer.C:
				t.Fatal("timed out awaiting fixture lifecycle")
			}
		}
	}

	wait(func(e Event) bool {
		return e.TurnID == firstTurn.ID && e.Kind == EventTool && e.ToolStatus == agentcli.ToolRunning
	})

	secondTurn, err := service.Send(second.ID, "finish")
	if err != nil {
		t.Fatal(err)
	}

	wait(func(e Event) bool {
		return e.TurnID == secondTurn.ID && e.Kind == EventStatus && e.Status == chatstore.StatusCompleted
	})

	if err := service.Cancel(first.ID); err != nil {
		t.Fatal(err)
	}

	wait(func(e Event) bool {
		return e.TurnID == firstTurn.ID && e.Kind == EventStatus && e.Status == chatstore.StatusCancelled
	})

	textTurn, err := service.Send(second.ID, "text-only")
	if err != nil {
		t.Fatal(err)
	}

	wait(func(e Event) bool {
		return e.TurnID == textTurn.ID && e.Kind == EventStatus && e.Status == chatstore.StatusCompleted
	})

	assertTurnTools := func(session, turn string, terminal agentcli.ToolStatus, action toolaction.Action) {
		t.Helper()

		var tools []Event
		for _, event := range captured {
			if event.Kind == EventTool && event.TurnID == turn {
				tools = append(tools, event)
			}
		}

		if len(tools) != 2 || tools[0].ToolStatus != agentcli.ToolRunning ||
			tools[1].ToolStatus != terminal {
			t.Fatalf("tool lifecycle: %+v", tools)
		}

		for _, event := range tools {
			if event.SessionID != session || event.ToolID != "tool-1" ||
				event.ToolCategory != agentcli.ToolCommand || event.ToolAction != action || event.StartedAt <= 0 || event.UpdatedAt < event.StartedAt {
				t.Fatalf("misrouted tool activity: %+v", event)
			}
		}
	}

	assertTurnTools(first.ID, firstTurn.ID, agentcli.ToolCancelled, toolaction.ListFiles)
	assertTurnTools(second.ID, secondTurn.ID, agentcli.ToolCompleted, toolaction.GitDiff)

	for _, event := range captured {
		if event.Kind == EventTool && event.TurnID == secondTurn.ID && event.ToolStatus == agentcli.ToolCompleted {
			detail := event.ToolDetails
			if detail == nil || detail.Command != "git diff" || !detail.CommandOmitted ||
				detail.ExitCode == nil || *detail.ExitCode != 0 || detail.OutputBytes == nil ||
				*detail.OutputBytes != len("private-secret") || !detail.OutputOmitted || len(detail.OutputPreview) != 0 {
				t.Fatalf("real fixture detail not bridged safely: %+v", detail)
			}
		}
	}

	for _, event := range captured {
		if event.TurnID == textTurn.ID && event.Kind == EventTool {
			t.Fatal("text-only turn fabricated tool activity")
		}
	}

	data, err := json.Marshal(captured)
	if err != nil || strings.Contains(string(data), "private-secret") {
		t.Fatal("raw provider tool data leaked")
	}

	// This assertion runs when the redacted storage migration is present.
	// The isolated adapter branch also compiles before that sibling lands.
	if _, supported := any(store).(activityStore); supported {
		assertHistory := func(session, turn string, status agentcli.ToolStatus, action toolaction.Action) {
			t.Helper()

			rows, err := service.ListToolActivity(session)

			if err != nil || len(rows) != 1 || rows[0].SessionID != session ||
				rows[0].TurnID != turn || rows[0].ToolID != "tool-1" ||
				rows[0].ToolStatus != string(status) || rows[0].ToolAction != string(action) || rows[0].StartedAt <= 0 || rows[0].UpdatedAt < rows[0].StartedAt {
				t.Fatalf("persisted tool history: %+v %v", rows, err)
			}
		}

		assertHistory(first.ID, firstTurn.ID, agentcli.ToolCancelled, toolaction.ListFiles)
		assertHistory(second.ID, secondTurn.ID, agentcli.ToolCompleted, toolaction.GitDiff)

		if err := service.Close(); err != nil {
			t.Fatal(err)
		}

		reopened := openStore(t, path)
		defer reopened.Close()

		rows, err := any(reopened).(activityStore).ListToolActivity(context.Background(), first.ID)
		if err != nil || len(rows) != 1 || rows[0].ToolStatus != string(agentcli.ToolCancelled) {
			t.Fatalf("tool history after reopening: %+v %v", rows, err)
		}
		rows, err = reopened.ListToolActivity(context.Background(), second.ID)
		if err != nil || len(rows) != 1 || rows[0].ToolDetails == nil ||
			rows[0].ToolDetails.Command != "git diff" || !rows[0].ToolDetails.OutputOmitted ||
			rows[0].ToolDetails.ExitCode == nil || *rows[0].ToolDetails.ExitCode != 0 {
			t.Fatalf("safe tool details not persisted across reopen: %+v %v", rows, err)
		}
	}
}
