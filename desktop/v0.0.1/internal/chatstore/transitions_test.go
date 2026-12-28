package chatstore

import (
	"context"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
)

func TestTurnTransitionAndCancellation(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, filepath.Join(t.TempDir(), "history.sqlite"))

	session := createTestSession(t, store, "cat5")
	turn := startTestTurn(t, store, session.ID, "Cancel me")
	wantError(t, store.FinishTurn(ctx, turn.ID, StatusIdle, ""), ErrInvalid)
	wantError(t, store.FinishTurn(ctx, turn.ID, StatusCompleted, "bad"), ErrInvalid)
	wantError(t, store.SaveProviderSession(ctx, turn.ID, ""), ErrInvalid)

	must(t, store.AppendAssistant(ctx, turn.ID, "partial"))
	must(t, store.FinishTurn(ctx, turn.ID, StatusCancelled, "cancelled"))
	wantError(t, store.AppendAssistant(ctx, turn.ID, "late"), ErrConflict)
	wantError(t, store.SaveProviderSession(ctx, turn.ID, "stale"), ErrConflict)
	wantError(t, store.FinishTurn(ctx, turn.ID, StatusCompleted, ""), ErrConflict)

	next := startTestTurn(t, store, session.ID, "Try again")
	must(t, store.SaveProviderSession(ctx, next.ID, "new-resume"))
	must(t, store.FinishTurn(ctx, next.ID, StatusFailed, "provider said no"))

	got, err := store.GetSession(ctx, session.ID)
	must(t, err)
	if got.Status != StatusFailed || got.ProviderSessionID != "new-resume" {
		t.Fatalf("unexpected final session: %+v", got)
	}

	messages, err := store.ListMessages(ctx, session.ID)
	must(t, err)
	if len(messages) != 4 || messages[1].Content != "partial" ||
		messages[1].Status != StatusCancelled || messages[3].Error != "provider said no" {
		t.Fatalf("unexpected final messages: %+v", messages)
	}
}

func TestConcurrentStartTurn(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	first := openTestStore(t, path)
	second := openTestStore(t, path)
	session := createTestSession(t, first, "black")

	const attempts = 12
	outcomes := make(chan error, attempts)
	start := make(chan struct{})
	var group sync.WaitGroup

	for i := range attempts {
		store := first
		if i%2 == 1 {
			store = second
		}

		group.Add(1)
		go func() {
			defer group.Done()
			<-start
			_, err := store.StartTurn(ctx, session.ID, "parallel")
			outcomes <- err
		}()
	}

	close(start)
	group.Wait()
	close(outcomes)

	succeeded := 0
	for err := range outcomes {
		if err == nil {
			succeeded++
			continue
		}

		wantError(t, err, ErrConflict)
	}

	if succeeded != 1 {
		t.Fatalf("expected one winner, got %d", succeeded)
	}

	messages, err := first.ListMessages(ctx, session.ID)
	must(t, err)
	if len(messages) != 2 {
		t.Fatalf("expected only one turn, got %d messages", len(messages))
	}

	var statuses []Status
	for _, message := range messages {
		statuses = append(statuses, message.Status)
	}

	if !reflect.DeepEqual(statuses, []Status{StatusCompleted, StatusRunning}) {
		t.Fatalf("unexpected concurrent statuses: %v", statuses)
	}
}

func TestInvalidInputAndContext(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, filepath.Join(t.TempDir(), "history.sqlite"))
	_, err := store.CreateSession(ctx, SessionInput{AgentID: "black"})
	wantError(t, err, ErrInvalid)

	_, err = store.GetSession(ctx, "unknown")
	wantError(t, err, ErrNotFound)

	_, err = store.StartTurn(ctx, "unknown", "hello")
	wantError(t, err, ErrNotFound)

	session := createTestSession(t, store, "black")
	_, err = store.StartTurn(ctx, session.ID, "  ")
	wantError(t, err, ErrInvalid)

	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	_, err = store.StartTurn(cancelled, session.ID, "test")
	wantError(t, err, context.Canceled)

	got, err := store.GetSession(ctx, session.ID)
	must(t, err)
	if got.Status != StatusIdle {
		t.Fatalf("cancelled call changed session: %+v", got)
	}

	messages, err := store.ListMessages(ctx, session.ID)
	must(t, err)
	if len(messages) != 0 {
		t.Fatalf("cancelled call inserted messages: %+v", messages)
	}
}
