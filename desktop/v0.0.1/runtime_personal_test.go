package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/appdata"
	"gauas.local/clawen/internal/chatstore"
)

func TestPersonalChatBindingWithoutPicker(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux native CLI fixture")
	}

	cliDir := t.TempDir()
	t.Setenv("PATH", cliDir)
	appRoot := t.TempDir()
	t.Setenv("XDG_DATA_HOME", appRoot)
	t.Setenv("CLAWEN_TEST_PERSONAL_ROOT", filepath.Join(appRoot, "clawen", "personal-chat"))

	fixture := `#!/bin/sh
set -eu
case "$*" in
  *"login status"*) printf 'Logged in\n'; exit 0 ;;
esac
case "$*" in
  *"--sandbox read-only"*"--ask-for-approval never"*"exec"*"--json"*) ;;
  *) exit 8 ;;
esac
case "$PWD" in
  "$CLAWEN_TEST_PERSONAL_ROOT"/*) ;;
  *) exit 9 ;;
esac
test ! -f sessions.sqlite3
prompt="$(/bin/cat | /usr/bin/tail -n 1)"
case "$prompt" in
  'xin chào') case "$*" in *"exec --color never resume"*) exit 11 ;; esac ;;
  'follow-up') case "$*" in *"exec --color never resume"*"550e8400-e29b-41d4-a716-446655440000"*) ;; *) exit 12 ;; esac ;;
  *) exit 10 ;;
esac
printf '%s\n' '{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}'
printf '%s\n' '{"type":"item.updated","item":{"id":"message1","type":"agent_message","text":"fixture"}}'
printf '%s\n' '{"type":"item.completed","item":{"id":"message1","type":"agent_message","text":"fixture response"}}'
printf '%s\n' '{"type":"turn.completed"}'
`
	if err := os.WriteFile(filepath.Join(cliDir, "codex"), []byte(fixture), 0700); err != nil {
		t.Fatal(err)
	}

	binding, events := personalBindingFixture(t)
	defer binding.shutdown(context.Background())
	assertNoPersonalDirectory(t, appRoot)

	if _, err := binding.CreateSession(chatstore.SessionInput{}); !errors.Is(err, agentruntime.ErrAgent) {
		t.Fatalf("zero identity accepted: %v", err)
	}

	if _, err := binding.CreateSession(chatstore.SessionInput{AgentID: "../../unknown", Provider: "codex"}); !errors.Is(err, agentruntime.ErrAgent) {
		t.Fatalf("unknown identity accepted: %v", err)
	}

	assertNoPersonalDirectory(t, appRoot)
	agent, err := binding.CreateAgent(chatstore.AgentInput{Name: "Andy", Avatar: "black", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}

	malicious := chatstore.SessionInput{AgentID: agent.ID, Provider: "codex", WorkingDir: t.TempDir()}
	if _, err := binding.CreateSession(malicious); !errors.Is(err, errPickedFolder) {
		t.Fatalf("explicit unapproved project accepted: %v", err)
	}

	malicious.WorkingDir = ""
	malicious.WorkspaceID = "unknown-workspace"
	if _, err := binding.CreateSession(malicious); !errors.Is(err, agentruntime.ErrWorkspace) {
		t.Fatalf("unknown persisted workspace accepted: %v", err)
	}

	session, err := binding.CreateSession(chatstore.SessionInput{AgentID: agent.ID})
	if err != nil {
		t.Fatal(err)
	}

	if !session.Personal || session.WorkspaceID != "" || session.ProjectID != "" ||
		!strings.HasPrefix(session.WorkingDir, filepath.Join(appRoot, "clawen", "personal-chat")+string(filepath.Separator)) {
		t.Fatalf("wrong personal chat context: %+v", session)
	}

	if _, err := binding.CreateSession(chatstore.SessionInput{AgentID: agent.ID, WorkingDir: session.WorkingDir}); !errors.Is(err, errPickedFolder) {
		t.Fatalf("raw private workspace path bypassed picker: %v", err)
	}

	workspaces, err := binding.ListWorkspaces("")
	if err != nil || len(workspaces) != 0 {
		t.Fatalf("personal chat invented project folder metadata: %+v %v", workspaces, err)
	}

	turn, err := binding.Send(session.ID, "xin chào")
	if err != nil {
		t.Fatal(err)
	}
	assertBindingTurn(t, events, turn)

	binding.shutdown(context.Background())
	if err := os.Remove(session.WorkingDir); err != nil {
		t.Fatal(err)
	}

	reopened, resumeEvents := personalBindingFixture(t)
	defer reopened.shutdown(context.Background())

	sessions, err := reopened.ListSessions("")
	if err != nil || len(sessions) != 1 || !sessions[0].Personal ||
		sessions[0].WorkingDir != session.WorkingDir || sessions[0].ProviderSessionID != fakeProviderSession {
		t.Fatalf("restart lost personal chat: %+v %v", sessions, err)
	}

	second, err := reopened.Send(session.ID, "follow-up")
	if err != nil {
		t.Fatal(err)
	}
	assertBindingTurn(t, resumeEvents, second)

	history, err := reopened.ListMessages(session.ID)
	if err != nil || len(history) != 4 || history[0].Content != "xin chào" ||
		history[3].Content != "fixture response" {
		t.Fatalf("personal history lost: %+v %v", history, err)
	}
	if err := os.Remove(session.WorkingDir); err != nil {
		t.Fatal(err)
	}

	if err := os.Symlink(t.TempDir(), session.WorkingDir); err != nil {
		t.Fatal(err)
	}

	if _, err := reopened.Send(session.ID, "unsafe"); !errors.Is(err, agentruntime.ErrPersonalWorkspace) {
		t.Fatalf("redirected scratch folder was accepted: %v", err)
	}

	unchanged, err := reopened.ListMessages(session.ID)
	if err != nil || len(unchanged) != 4 {
		t.Fatalf("unsafe folder caused history mutation: %+v %v", unchanged, err)
	}

}

func personalBindingFixture(t *testing.T) (*Runtime, chan agentruntime.Event) {
	t.Helper()

	data, err := appdata.Open()
	if err != nil {
		t.Fatal(err)
	}

	store, err := chatstore.Open(context.Background(), data.DatabasePath)
	if err != nil {
		data.Close()
		t.Fatal(err)
	}

	events := make(chan agentruntime.Event, 16)
	service, err := agentruntime.NewWithPersonalFolder(store, agentcli.NewRegistry(), func(event agentruntime.Event) {
		events <- event
	}, data.PersonalFolder)
	if err != nil {
		store.Close()
		data.Close()
		t.Fatal(err)
	}

	return &Runtime{service: service, data: data, pickedWorkspaces: make(map[string]struct{})}, events
}

func assertNoPersonalDirectory(t *testing.T, root string) {
	t.Helper()

	_, err := os.Lstat(filepath.Join(root, "clawen", "personal-chat"))
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("invalid identity allocated a personal directory: %v", err)
	}
}
