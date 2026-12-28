package chatstore

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
)

func TestPersonalMigrationPreservesExistingWorkspace(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "sessions.sqlite3")
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	tx, err := db.BeginTx(ctx, nil)
	must(t, err)
	must(t, applyMigration(ctx, tx, 1, migrationV1))

	folder := t.TempDir()
	_, err = tx.ExecContext(ctx, `INSERT INTO sessions
		(id, agent_id, provider, working_dir, title, status, created_at, updated_at)
		VALUES ('old','black','codex',?,'Old','idle',1,2)`, folder)
	must(t, err)
	must(t, applyMigration(ctx, tx, 2, migrationV2))
	must(t, tx.Commit())
	must(t, db.Close())

	store := openTestStore(t, path)
	old, err := store.GetSession(ctx, "old")
	must(t, err)
	if old.Personal || old.WorkspaceID == "" || old.WorkingDir != folder {
		t.Fatalf("migration changed old conversation: %+v", old)
	}

	personalFolder := t.TempDir()
	personal, err := store.CreatePersonalSession(ctx, SessionInput{AgentID: "black", Provider: "codex"}, personalFolder)
	must(t, err)
	if !personal.Personal || personal.WorkspaceID != "" || personal.ProjectID != "" ||
		personal.WorkingDir != personalFolder {
		t.Fatalf("personal chat registered a project folder: %+v", personal)
	}

	sessions, err := store.ListSessions(ctx, "")
	must(t, err)
	if len(sessions) != 2 || !sessions[0].Personal || sessions[1].Personal {
		t.Fatalf("personal metadata missing from batch read: %+v", sessions)
	}

	workspaces, err := store.ListWorkspaces(ctx, "")
	must(t, err)
	if len(workspaces) != 1 || workspaces[0].ID != old.WorkspaceID {
		t.Fatalf("personal chat polluted workspace list: %+v", workspaces)
	}

	_, err = store.CreatePersonalSession(ctx, SessionInput{
		AgentID: "black", Provider: "codex", WorkingDir: personalFolder,
	}, personalFolder)
	wantError(t, err, ErrInvalid)
}
