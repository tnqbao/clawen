package chatstore

import (
	"context"
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"
)

func TestModelMigrationV10RollbackPreservesHistory(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "v10.sqlite")
	session, messages := createV4Fixture(t, path)
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	tx, err := db.BeginTx(ctx, nil)
	must(t, err)
	for i, migration := range [][]string{migrationV5, migrationV6, migrationV7, migrationV8, migrationV9, migrationV10} {
		must(t, applyMigration(ctx, tx, i+5, migration))
	}
	must(t, tx.Commit())
	must(t, db.Close())
	original := migrationV11
	migrationV11 = append(append([]string{}, original...), "invalid fixture SQL")
	_, err = Open(ctx, path)
	migrationV11 = original
	if err == nil {
		t.Fatal("expected failure")
	}
	db, err = sql.Open("sqlite", connectionURI(path))
	must(t, err)
	var version, columns int
	must(t, db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version))
	must(t, db.QueryRowContext(ctx, "SELECT COUNT(*) FROM pragma_table_info('sessions') WHERE name IN ('model','effort')").Scan(&columns))
	must(t, db.Close())
	if version != 10 || columns != 0 {
		t.Fatalf("migration failed to roll back: version=%d columns=%d", version, columns)
	}
	store := openTestStore(t, path)
	got, err := store.GetSession(ctx, session.ID)
	must(t, err)
	rows, err := store.ListMessages(ctx, session.ID)
	must(t, err)
	if !reflect.DeepEqual(got, session) || !reflect.DeepEqual(rows, messages) {
		t.Fatal("migration changed historical values")
	}
}

func TestModelSelectionPersistenceAndAdmission(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "model.sqlite")
	store := openTestStore(t, path)
	session := createTestSession(t, store, "black")
	_, err := store.SetSessionModelOptions(ctx, session.ID, "-bad", "")
	wantError(t, err, ErrInvalid)
	_, err = store.SetSessionModelOptions(ctx, session.ID, "", "high")
	wantError(t, err, ErrInvalid)
	_, err = store.SetSessionModelOptions(ctx, session.ID, "fixture", "high")
	must(t, err)
	_, err = store.StartTurnWithModelOptions(ctx, session.ID, "stale", "fixture", "low")
	wantError(t, err, ErrConflict)
	turn, err := store.StartTurnWithModelOptions(ctx, session.ID, "valid", "fixture", "high")
	must(t, err)
	_, err = store.SetSessionModelOptions(ctx, session.ID, "fixture", "low")
	wantError(t, err, ErrConflict)
	must(t, store.FinishTurn(ctx, turn.ID, StatusCompleted, ""))
	_, err = store.SetSessionModelOptions(ctx, session.ID, "fixture", "low")
	must(t, err)
	second := startTestTurn(t, store, session.ID, "next")
	must(t, store.SaveProviderSession(ctx, second.ID, "provider-id"))
	must(t, store.FinishTurn(ctx, second.ID, StatusCompleted, ""))
	_, err = store.SetSessionModelOptions(ctx, session.ID, "", "")
	wantError(t, err, ErrConflict)
	must(t, store.Close())
	store = openTestStore(t, path)
	got, err := store.GetSession(ctx, session.ID)
	must(t, err)
	rows, err := store.ListMessages(ctx, session.ID)
	must(t, err)
	if got.Model != "fixture" || got.Effort != "low" || len(rows) != 4 || rows[0].Effort != "high" || rows[1].Effort != "high" || rows[2].Effort != "low" || rows[3].Effort != "low" {
		t.Fatalf("durable snapshot mismatch: %+v %+v", got, rows)
	}
}
