package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/terminal"
)

func TestContextTerminalStartsInHomeOrRegisteredWorkspace(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("native PTY fixture on Linux")
	}

	home := t.TempDir()
	t.Setenv("HOME", home)
	workspaceDir := filepath.Join(t.TempDir(), "project source")
	if err := os.Mkdir(workspaceDir, 0o700); err != nil {
		t.Fatal(err)
	}

	store, err := chatstore.Open(context.Background(), filepath.Join(t.TempDir(), "chat.sqlite"))
	if err != nil {
		t.Fatal(err)
	}

	service, err := agentruntime.New(store, agentcli.NewRegistry(), nil)
	if err != nil {
		store.Close()
		t.Fatal(err)
	}
	defer service.Close()

	workspace, err := service.CreateWorkspace(chatstore.WorkspaceInput{Name: "Source", Path: workspaceDir})
	if err != nil {
		t.Fatal(err)
	}

	events := make(chan terminal.Event, 64)
	manager := terminal.NewManager(func(event terminal.Event) { events <- event })
	defer manager.Shutdown()

	binding := &Runtime{service: service, terminals: manager}
	if _, err := binding.OpenContextTerminal(workspaceDir, 90, 24); !errors.Is(err, errTerminalWorkspace) {
		t.Fatalf("unchecked directory accepted as workspace ID: %v", err)
	}
	if _, err := binding.OpenTerminal(workspaceDir, 90, 24); !errors.Is(err, errTerminalWorkspace) {
		t.Fatalf("raw path must still be independently picked: %v", err)
	}

	for _, test := range []struct{ name, workspaceID, path string }{
		{name: "personal home", path: home},
		{name: "active workspace", workspaceID: workspace.ID, path: workspaceDir},
	} {
		t.Run(test.name, func(t *testing.T) {
			directory, err := binding.TerminalStartDirectory(test.workspaceID)
			if err != nil || directory != test.path {
				t.Fatalf("starting directory = %q, %v; want %q", directory, err, test.path)
			}

			session, err := binding.OpenContextTerminal(test.workspaceID, 90, 24)
			if err != nil || session.CWD != test.path {
				t.Fatalf("terminal session = %+v, %v; want %q", session, err, test.path)
			}
			defer binding.CloseTerminal(session.ID)

			if err := binding.WriteTerminal(session.ID, "printf 'ACTUAL_CWD=%s\\n' \"$PWD\"\n"); err != nil {
				t.Fatal(err)
			}
			waitTerminalOutput(t, events, session.ID, "ACTUAL_CWD="+test.path)
		})
	}
}
