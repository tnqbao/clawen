package chatstore

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"testing"
)

func openTestStore(t testing.TB, path string) *Store {
	t.Helper()

	store, err := Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() {
		_ = store.Close()
	})

	return store
}

func createTestSession(t testing.TB, store *Store, agentID string) Session {
	t.Helper()

	agent, err := store.CreateAgent(context.Background(), AgentInput{
		Name: agentID, Avatar: "black", Provider: "codex",
	})
	must(t, err)

	session, err := store.CreateSession(context.Background(), SessionInput{
		AgentID: agent.ID, Provider: "codex", WorkingDir: t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}

	return session
}

func startTestTurn(t testing.TB, store *Store, sessionID, prompt string) Turn {
	t.Helper()

	turn, err := store.StartTurn(context.Background(), sessionID, prompt)
	if err != nil {
		t.Fatal(err)
	}

	return turn
}

func must(t testing.TB, err error) {
	t.Helper()

	if err != nil {
		t.Fatal(err)
	}
}

func wantError(t testing.TB, err, target error) {
	t.Helper()

	if !errors.Is(err, target) {
		t.Fatalf("got error %v, want %v", err, target)
	}
}

func TestPersistenceAndOrdering(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "app data #1", "history.sqlite")
	store := openTestStore(t, path)
	created := createTestSession(t, store, "black")
	other := createTestSession(t, store, "orange")

	first := startTestTurn(t, store, created.ID, "Xin chào\nClawen")
	must(t, store.AppendAssistant(ctx, first.ID, "Hello"))
	must(t, store.SaveProviderSession(ctx, first.ID, "cli-session-123"))
	must(t, store.AppendAssistant(ctx, first.ID, ", world!"))
	must(t, store.FinishTurn(ctx, first.ID, StatusCompleted, ""))

	second := startTestTurn(t, store, created.ID, "Continue")
	must(t, store.AppendAssistant(ctx, second.ID, "Done"))
	must(t, store.FinishTurn(ctx, second.ID, StatusCompleted, ""))

	got, err := store.GetSession(ctx, created.ID)
	must(t, err)
	if got.Title != "Xin chào Clawen" || got.ProviderSessionID != "cli-session-123" ||
		got.Status != StatusCompleted || got.AgentID != created.AgentID ||
		got.Provider != "codex" || got.WorkingDir != created.WorkingDir {
		t.Fatalf("unexpected session: %+v", got)
	}

	sessions, err := store.ListSessions(ctx, "")
	must(t, err)
	if len(sessions) != 2 || sessions[0].ID != created.ID || sessions[1].ID != other.ID {
		t.Fatalf("unexpected session order: %+v", sessions)
	}

	filtered, err := store.ListSessions(ctx, other.AgentID)
	must(t, err)
	if len(filtered) != 1 || filtered[0].ID != other.ID {
		t.Fatalf("unexpected filtered sessions: %+v", filtered)
	}

	messages, err := store.ListMessages(ctx, created.ID)
	must(t, err)
	expected := []string{"Xin chào\nClawen", "Hello, world!", "Continue", "Done"}
	if len(messages) != len(expected) {
		t.Fatalf("expected %d messages, got %d", len(expected), len(messages))
	}

	for i, message := range messages {
		role := RoleUser
		if i%2 == 1 {
			role = RoleAssistant
		}

		if message.Sequence != int64(i+1) || message.Role != role ||
			message.Content != expected[i] || message.Status != StatusCompleted ||
			message.SessionID != created.ID {
			t.Fatalf("unexpected message %d: %+v", i, message)
		}
	}

	must(t, store.Close())
	store = openTestStore(t, path)

	reopened, err := store.GetSession(ctx, created.ID)
	must(t, err)
	if !reflect.DeepEqual(got, reopened) {
		t.Fatalf("session changed after restart: %+v", reopened)
	}

	reopenedMessages, err := store.ListMessages(ctx, created.ID)
	must(t, err)
	if !reflect.DeepEqual(messages, reopenedMessages) {
		t.Fatal("messages changed after restart")
	}
}

func TestRecoverInterrupted(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	store := openTestStore(t, path)

	session := createTestSession(t, store, "cat4")
	turn := startTestTurn(t, store, session.ID, "Keep partial output")
	must(t, store.AppendAssistant(ctx, turn.ID, "partial"))
	must(t, store.SaveProviderSession(ctx, turn.ID, "resume-me"))

	finished := createTestSession(t, store, "calico")
	finishedTurn := startTestTurn(t, store, finished.ID, "Finished")
	must(t, store.FinishTurn(ctx, finishedTurn.ID, StatusCompleted, ""))

	must(t, store.Close())
	store = openTestStore(t, path)
	count, err := store.RecoverInterrupted(ctx)
	must(t, err)
	if count != 1 {
		t.Fatalf("unexpected recovered count: %d", count)
	}

	got, err := store.GetSession(ctx, session.ID)
	must(t, err)
	if got.Status != StatusInterrupted || got.ProviderSessionID != "resume-me" {
		t.Fatalf("unexpected recovered session: %+v", got)
	}

	messages, err := store.ListMessages(ctx, session.ID)
	must(t, err)
	if len(messages) != 2 || messages[0].Status != StatusCompleted ||
		messages[1].Status != StatusInterrupted || messages[1].Content != "partial" ||
		messages[1].Error == "" {
		t.Fatalf("partial output was not preserved: %+v", messages)
	}

	gotFinished, err := store.GetSession(ctx, finished.ID)
	must(t, err)
	if gotFinished.Status != StatusCompleted {
		t.Fatalf("completed session mutated: %+v", gotFinished)
	}

	count, err = store.RecoverInterrupted(ctx)
	must(t, err)
	if count != 0 {
		t.Fatalf("repeat recovery modified %d turns", count)
	}

	next := startTestTurn(t, store, session.ID, "New turn")
	if next.User.Sequence != 3 {
		t.Fatalf("expected sequence 3 after restart, got %d", next.User.Sequence)
	}
}
