package chatstore

import (
	"context"
	"database/sql"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"gauas.local/clawen/internal/toolaction"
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

func TestWaitActivityMigrationV5PreservesRowsAndRollback(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "v5.sqlite")
	session, messages := createV4Fixture(t, path)
	var assistant Message
	for _, message := range messages {
		if message.Role == RoleAssistant {
			assistant = message
		}
	}
	if assistant.ID == "" {
		t.Fatal("fixture did not create assistant message")
	}

	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	tx, err := db.BeginTx(ctx, nil)
	must(t, err)
	must(t, applyMigration(ctx, tx, 5, migrationV5))
	timestamp := time.Now().UnixMilli()
	_, err = tx.ExecContext(ctx, `INSERT INTO tool_activity
		(assistant_message_id,tool_id,category,status,created_at,action,updated_at)
		VALUES (?, 'tool-1', 'tool', 'completed', ?, 'generic', ?),
		(?, 'tool-2', 'command', 'cancelled', ?, 'git-status', ?),
		(?, 'tool-3', 'command', 'failed', ?, 'generic', 0)`,
		assistant.ID, time.UnixMilli(timestamp).UnixNano(), time.UnixMilli(timestamp+5000).UnixNano(),
		assistant.ID, time.UnixMilli(timestamp+6000).UnixNano(), time.UnixMilli(timestamp+7000).UnixNano(),
		assistant.ID, time.UnixMilli(timestamp+8000).UnixNano())
	must(t, err)
	must(t, tx.Commit())
	old := &Store{db: db}
	before, err := legacyToolRows(ctx, old, session.ID)
	must(t, err)
	must(t, old.Close())

	// Prove DDL and row-copy are atomic even after the table was replaced.
	original := migrationV6
	migrationV6 = append(append([]string(nil), original...), "invalid fixture statement")
	_, err = Open(ctx, path)
	migrationV6 = original
	if err == nil {
		t.Fatal("injected migration failure should roll back")
	}
	db, err = sql.Open("sqlite", connectionURI(path))
	must(t, err)
	var version, staged int
	must(t, db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version))
	must(t, db.QueryRowContext(ctx, "SELECT COUNT(*) FROM sqlite_master WHERE name='tool_activity_v6'").Scan(&staged))
	old = &Store{db: db}
	afterRollback, err := legacyToolRows(ctx, old, session.ID)
	must(t, err)
	must(t, old.Close())
	if version != 5 || staged != 0 || !reflect.DeepEqual(before, afterRollback) {
		t.Fatalf("rollback changed old rows or schema: %d %d %+v", version, staged, afterRollback)
	}

	store := openTestStore(t, path)
	after, err := store.ListToolActivity(ctx, session.ID)
	must(t, err)
	gotSession, err := store.GetSession(ctx, session.ID)
	must(t, err)
	gotMessages, err := store.ListMessages(ctx, session.ID)
	must(t, err)
	if !reflect.DeepEqual(before, after) || !reflect.DeepEqual(session, gotSession) || !reflect.DeepEqual(messages, gotMessages) {
		t.Fatalf("migration modified original tool or chat history: %+v", after)
	}

	turn := startTestTurn(t, store, session.ID, "explicit wait")
	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "command", "running", "wait", timestamp+9000, timestamp+9000))
	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "command", "completed", "wait", timestamp+9000, timestamp+14000))
	must(t, store.FinishTurn(ctx, turn.ID, StatusCompleted, ""))
	must(t, store.Close())

	store = openTestStore(t, path)
	all, err := store.ListToolActivity(ctx, session.ID)
	must(t, err)
	if len(all) != 4 || !reflect.DeepEqual(before, all[:len(before)]) ||
		all[3].ToolAction != "wait" || all[3].ToolStatus != "completed" ||
		all[3].StartedAt != timestamp+9000 || all[3].UpdatedAt != timestamp+14000 {
		t.Fatalf("wait action was not durably preserved: %+v", all)
	}
	var violations int
	must(t, store.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM pragma_foreign_key_check").Scan(&violations))
	if violations != 0 {
		t.Fatalf("migration introduced %d foreign key violations", violations)
	}
}

func legacyToolRows(ctx context.Context, store *Store, sessionID string) ([]ToolActivity, error) {
	return queryList(ctx, store.db, `SELECT messages.session_id, messages.turn_id,
		tool_activity.tool_id, tool_activity.category, tool_activity.status, tool_activity.action,
        tool_activity.created_at / 1000000, tool_activity.updated_at / 1000000, ''
		FROM messages JOIN tool_activity ON tool_activity.assistant_message_id = messages.id
		WHERE messages.session_id = ? ORDER BY messages.sequence, tool_activity.created_at, CAST(substr(tool_activity.tool_id, 6) AS INTEGER)`,
		scanToolActivity, sessionID)
}

func TestToolDetailV6MigrationAndPrivacy(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "v6.sqlite")
	session, messages := createV4Fixture(t, path)
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	tx, err := db.BeginTx(ctx, nil)
	must(t, err)
	must(t, applyMigration(ctx, tx, 5, migrationV5))
	must(t, applyMigration(ctx, tx, 6, migrationV6))
	started := time.Now().UnixMilli()
	_, err = tx.ExecContext(ctx, `INSERT INTO tool_activity(assistant_message_id,tool_id,category,status,created_at,action,updated_at)
		VALUES (?, 'tool-1','command','completed',?,'wait',?)`, messages[1].ID, time.UnixMilli(started).UnixNano(), time.UnixMilli(started+5000).UnixNano())
	must(t, err)
	must(t, tx.Commit())
	old := &Store{db: db}
	before, err := legacyToolRows(ctx, old, session.ID)
	must(t, err)
	must(t, old.Close())

	original := migrationV7
	migrationV7 = append(append([]string(nil), original...), "invalid fixture statement")
	_, err = Open(ctx, path)
	migrationV7 = original
	if err == nil {
		t.Fatal("injected v7 failure should roll back")
	}
	db, err = sql.Open("sqlite", connectionURI(path))
	must(t, err)
	var version, columns int
	must(t, db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version))
	must(t, db.QueryRowContext(ctx, "SELECT COUNT(*) FROM pragma_table_info('tool_activity') WHERE name='details'").Scan(&columns))
	old = &Store{db: db}
	restored, err := legacyToolRows(ctx, old, session.ID)
	must(t, err)
	must(t, old.Close())
	if version != 6 || columns != 0 || !reflect.DeepEqual(before, restored) {
		t.Fatalf("v7 rollback changed legacy DB: %d %d %+v", version, columns, restored)
	}

	store := openTestStore(t, path)
	rows, err := store.ListToolActivity(ctx, session.ID)
	must(t, err)
	if !reflect.DeepEqual(before, rows) || rows[0].ToolDetails != nil {
		t.Fatal("old history was fabricated or changed")
	}
	turn := startTestTurn(t, store, session.ID, "new details")
	start := &toolaction.Details{Tool: "command_execution", CommandSteps: []string{"cd", "go test ./..."}, CommandOmitted: true}
	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "command", "running", "test", started+6000, started+6000, start))
	unsafe := &toolaction.Details{Tool: "command_execution", Command: "cat private-secret/.env", OutputPreview: []string{"password=sk-protected"}}
	wantError(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "command", "completed", "test", started+6000, started+7000, unsafe), ErrInvalid)
	code, bytes, lines := 1, 28, 2
	complete := *start
	complete.ExitCode, complete.OutputBytes, complete.OutputLines = &code, &bytes, &lines
	complete.OutputPreview = []string{"FAIL [package omitted] 0.1s", "FAIL"}
	complete.OutputOmitted, complete.Failure = true, "exit"
	must(t, store.SaveToolActivity(ctx, turn.ID, "tool-1", "command", "failed", "test", started+6000, started+7000, &complete))
	must(t, store.FinishTurn(ctx, turn.ID, StatusCompleted, ""))
	must(t, store.Close())
	store = openTestStore(t, path)
	all, err := store.ListToolActivity(ctx, session.ID)
	must(t, err)
	if len(all) != 2 || !reflect.DeepEqual(before, all[:1]) || !reflect.DeepEqual(&complete, all[1].ToolDetails) {
		t.Fatalf("safe detail did not persist or old row changed: %+v", all)
	}
	var persisted string
	must(t, store.db.QueryRowContext(ctx, "SELECT details FROM tool_activity WHERE details<>''").Scan(&persisted))
	if len(persisted) > toolaction.MaxDetailBytes || strings.Contains(persisted, "private-secret") || strings.Contains(persisted, "sk-protected") {
		t.Fatal("private payload reached persistence")
	}
}
