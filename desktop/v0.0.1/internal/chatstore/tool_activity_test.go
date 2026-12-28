package chatstore

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func TestToolActivityPersistenceAndFinalization(t *testing.T) {
	ctx := context.Background()
	startedAt := time.Now().UnixMilli()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	store := openTestStore(t, path)
	session := createTestSession(t, store, "agent")
	turn := startTestTurn(t, store, session.ID, "use tool")

	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "file", "running", "read-file", startedAt, startedAt))
	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "file", "completed", "read-file", startedAt, startedAt+1))
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "file", "running", "read-file", startedAt, startedAt), ErrConflict)
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "file", "completed", "edit-file", startedAt, startedAt+5), ErrConflict)
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-2", "file", "running", "secret-token", startedAt, startedAt), ErrInvalid)
	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "file", "completed", "read-file", startedAt, startedAt+8))
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "web", "completed", "generic", startedAt, startedAt), ErrConflict)
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-1025", "web", "running", "generic", startedAt, startedAt), ErrInvalid)
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-01", "web", "running", "generic", startedAt, startedAt), ErrInvalid)
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-2", "private path", "running", "generic", startedAt, startedAt), ErrInvalid)

	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-2", "mcp", "running", "generic", startedAt, startedAt))
	must(t, store.FinishTurn(ctx, turn.ID, StatusCancelled, "cancelled"))
	must(t, store.Close())

	store = openTestStore(t, path)
	items, err := store.ListToolActivity(ctx, session.ID)
	must(t, err)
	if len(items) != 2 || items[0].ToolStatus != "completed" || items[1].ToolStatus != "cancelled" || items[0].ToolAction != "read-file" ||
		items[0].StartedAt != startedAt || items[0].UpdatedAt != startedAt+1 || items[1].UpdatedAt < items[1].StartedAt {
		t.Fatalf("tool state was not preserved: %+v", items)
	}

	next := startTestTurn(t, store, session.ID, "crash")
	must(t, store.SaveToolActivity(ctx, next.ID, "tool-1", "search", "running", "generic", startedAt, startedAt))
	_, err = store.RecoverInterrupted(ctx)
	must(t, err)

	items, err = store.ListToolActivity(ctx, session.ID)
	must(t, err)
	if len(items) != 3 || items[2].ToolStatus != "failed" {
		t.Fatalf("tool recovery incomplete: %+v", items)
	}
}

func TestLegacyToolActivityMigration(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	tx, err := db.BeginTx(ctx, nil)
	must(t, err)
	must(t, applyMigration(ctx, tx, 1, migrationV1))
	folder := t.TempDir()
	_, err = tx.ExecContext(ctx, `INSERT INTO sessions
      (id,agent_id,provider,working_dir,title,status,created_at,updated_at)
      VALUES ('old-session','black','codex',?,'Original','completed',1,2)`, folder)
	must(t, err)
	_, err = tx.ExecContext(ctx, `INSERT INTO messages
      (id,session_id,turn_id,role,content,status,sequence,created_at,updated_at)
      VALUES ('old-message','old-session','old-turn','assistant','Original','completed',1,1,2)`)
	must(t, err)
	must(t, applyMigration(ctx, tx, 2, migrationV2))
	must(t, applyMigration(ctx, tx, 3, migrationV3))
	startedAt := time.Now().UnixMilli()
	_, err = tx.ExecContext(ctx, `INSERT INTO tool_activity
      (assistant_message_id,tool_id,category,status,created_at)
      VALUES ('old-message','tool-1','command','completed',?)`, time.UnixMilli(startedAt).UnixNano())
	must(t, err)
	must(t, tx.Commit())
	must(t, db.Close())

	store := openTestStore(t, path)
	rows, err := store.ListToolActivity(ctx, "old-session")
	must(t, err)
	if len(rows) != 1 || rows[0].ToolAction != "generic" || rows[0].StartedAt != startedAt || rows[0].UpdatedAt != 0 || rows[0].ToolCategory != "command" || rows[0].ToolStatus != "completed" {
		t.Fatalf("migration fabricated detail or lost history: %+v", rows)
	}
}
