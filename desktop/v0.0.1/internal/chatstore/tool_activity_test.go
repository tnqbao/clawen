package chatstore

import (
	"context"
	"path/filepath"
	"testing"
)

func TestToolActivityPersistenceAndFinalization(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	store := openTestStore(t, path)
	session := createTestSession(t, store, "agent")
	turn := startTestTurn(t, store, session.ID, "use tool")

	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "file", "running"))
	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "file", "completed"))
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "file", "running"), ErrConflict)
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "web", "completed"), ErrConflict)
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-1025", "web", "running"), ErrInvalid)
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-01", "web", "running"), ErrInvalid)
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-2", "private path", "running"), ErrInvalid)

	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-2", "mcp", "running"))
	must(t, store.FinishTurn(ctx, turn.ID, StatusCancelled, "cancelled"))
	must(t, store.Close())

	store = openTestStore(t, path)
	items, err := store.ListToolActivity(ctx, session.ID)
	must(t, err)
	if len(items) != 2 || items[0].ToolStatus != "completed" || items[1].ToolStatus != "cancelled" {
		t.Fatalf("tool state was not preserved: %+v", items)
	}

	next := startTestTurn(t, store, session.ID, "crash")
	must(t, store.SaveToolActivity(ctx, next.ID, "tool-1", "search", "running"))
	_, err = store.RecoverInterrupted(ctx)
	must(t, err)

	items, err = store.ListToolActivity(ctx, session.ID)
	must(t, err)
	if len(items) != 3 || items[2].ToolStatus != "failed" {
		t.Fatalf("tool recovery incomplete: %+v", items)
	}
}
