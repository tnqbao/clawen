package chatstore

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestSchema(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "private", "history.sqlite")
	store := openTestStore(t, path)

	var version, foreignKeys int
	must(t, store.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version))
	must(t, store.db.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&foreignKeys))
	if version != schemaVersion || foreignKeys != 1 {
		t.Fatalf("bad database initialization: version=%d foreign_keys=%d", version, foreignKeys)
	}

	var mode string
	must(t, store.db.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode))
	if mode != "wal" {
		t.Fatalf("expected WAL, got %s", mode)
	}

	must(t, store.Close())
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	_, err = db.ExecContext(ctx, "PRAGMA user_version = 99")
	must(t, err)
	must(t, db.Close())

	_, err = Open(ctx, path)
	if err == nil || !strings.Contains(err.Error(), "unsupported chat schema version") {
		t.Fatalf("unexpected future schema result: %v", err)
	}
}

func TestFilePermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows inherits the user's application data directory ACL")
	}

	path := filepath.Join(t.TempDir(), "private", "history.sqlite")
	store := openTestStore(t, path)
	createTestSession(t, store, "black")

	files := map[string]os.FileMode{
		path: 0o600, filepath.Dir(path): 0o700,
		path + "-wal": 0o600, path + "-shm": 0o600,
	}
	for file, wanted := range files {
		info, err := os.Stat(file)
		must(t, err)
		if info.Mode().Perm() != wanted {
			t.Fatalf("file mode %s: got %o, want %o", file, info.Mode().Perm(), wanted)
		}
	}
}

func TestListQueriesUseIndexes(t *testing.T) {
	store := openTestStore(t, filepath.Join(t.TempDir(), "history.sqlite"))

	queries := []struct {
		statement string
		args      []any
		index     string
	}{
		{"SELECT " + sessionColumns + sessionJoin + " ORDER BY sessions.updated_at DESC, sessions.id", nil, "sessions_updated"},
		{"SELECT " + sessionColumns + sessionJoin + " WHERE agent_id = ? ORDER BY sessions.updated_at DESC, sessions.id", []any{"black"}, "sessions_agent_updated"},
		{"SELECT " + messageColumns + " FROM messages WHERE session_id = ? ORDER BY sequence", []any{"session-1"}, "sqlite_autoindex_messages"},
	}

	for _, query := range queries {
		plan := explainQuery(t, store, query.statement, query.args)
		if !strings.Contains(plan, query.index) || strings.Contains(plan, "TEMP B-TREE") {
			t.Fatalf("query must use ordering index %s: %s", query.index, plan)
		}
	}
}

func explainQuery(t *testing.T, store *Store, statement string, args []any) string {
	t.Helper()

	rows, err := store.db.QueryContext(context.Background(), "EXPLAIN QUERY PLAN "+statement, args...)
	must(t, err)
	defer rows.Close()

	var plans []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		must(t, rows.Scan(&id, &parent, &unused, &detail))
		plans = append(plans, detail)
	}

	must(t, rows.Err())

	return strings.Join(plans, "; ")
}

func BenchmarkListSessions(b *testing.B) {
	ctx := context.Background()
	store := openTestStore(b, filepath.Join(b.TempDir(), "history.sqlite"))

	for i := range 200 {
		createTestSession(b, store, fmt.Sprintf("agent-%d", i%10))
	}

	b.ResetTimer()
	for range b.N {
		sessions, err := store.ListSessions(ctx, "")
		must(b, err)
		if len(sessions) != 200 {
			b.Fatalf("unexpected sessions count %d", len(sessions))
		}
	}
}
