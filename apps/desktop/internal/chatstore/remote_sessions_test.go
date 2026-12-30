package chatstore

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"gauas.local/clawen/internal/workspacehost"
)

func TestRemoteBindingSurvivesCrashRecovery(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "chat.sqlite")
	store := openTestStore(t, path)
	agent, err := store.CreateAgent(ctx, AgentInput{Name: "Remote", Avatar: "black", Provider: "codex"})
	must(t, err)
	target, err := workspacehost.NewTarget(workspacehost.Profile{ID: "0123456789abcdef0123456789abcdef", Name: "Remote fixture", Kind: workspacehost.WSL, Distribution: "Fixture", ProjectPath: "/fixture/path"})
	must(t, err)
	session, err := store.CreateRemoteSession(ctx, SessionInput{AgentID: agent.ID, Provider: "codex"}, target)
	must(t, err)
	turn, err := store.StartTurn(ctx, session.ID, "interrupted")
	must(t, err)
	must(t, store.AppendAssistant(ctx, turn.ID, "partial"))
	must(t, store.Close())

	store = openTestStore(t, path)
	count, err := store.RecoverInterrupted(ctx)
	must(t, err)
	if count != 1 {
		t.Fatalf("recovered %d", count)
	}
	read, err := store.GetSession(ctx, session.ID)
	must(t, err)
	if !read.RemoteResumeBlocked || read.Status != StatusInterrupted || read.HostScope != target.Scope() || read.HostID != target.ProfileID() {
		t.Fatalf("bad recovery: %+v", read)
	}
	if _, err := store.StartTurn(ctx, session.ID, "unsafe retry"); !errors.Is(err, ErrRemoteResumeBlocked) {
		t.Fatalf("retry admitted: %v", err)
	}
	if _, err := store.SetSessionModelOptions(ctx, session.ID, "model", ""); err == nil {
		t.Fatal("remote model accepted")
	}
}
