package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func TestProviderContinuationOwnershipAcrossConnections(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	s := openTestStore(t, path)
	other := openTestStore(t, path)
	a := createTestSession(t, s, "first")
	b := createTestSession(t, s, "second")
	ta := startTestTurn(t, s, a.ID, "one")
	tb := startTestTurn(t, other, b.ID, "two")

	var errorsByTurn [2]error
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); errorsByTurn[0] = s.SaveProviderSession(ctx, ta.ID, "same-resume") }()
	go func() { defer wg.Done(); errorsByTurn[1] = other.SaveProviderSession(ctx, tb.ID, "SAME-RESUME") }()
	wg.Wait()

	wins := 0
	for _, err := range errorsByTurn {
		if err == nil {
			wins++
			continue
		}
		wantError(t, err, ErrProviderSessionOwned)
	}
	if wins != 1 {
		t.Fatalf("provider continuation must have one owner: %v", errorsByTurn)
	}

	owner := ta
	if errorsByTurn[0] != nil {
		owner = tb
	}
	wantError(t, s.SaveProviderSession(ctx, owner.ID, "replacement"), ErrProviderSessionOwned)
	must(t, s.SaveProviderSession(ctx, owner.ID, "same-resume"))
}

func TestProviderOwnershipMigrationPreservesLegacyAmbiguity(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "legacy.sqlite")
	s := openTestStore(t, path)
	a := createTestSession(t, s, "first")
	b := createTestSession(t, s, "second")
	completedForkTurn(t, s, a.ID, "one", "answer")
	completedForkTurn(t, s, b.ID, "two", "answer")
	// Authentic pre-v13 schema can contain duplicate provider continuation IDs.
	_, err := s.db.ExecContext(ctx, `UPDATE sessions SET provider_session_id='legacy-shared' WHERE id IN (?,?)`, a.ID, b.ID)
	must(t, err)
	originalA, err := s.GetSession(ctx, a.ID)
	must(t, err)
	originalB, err := s.GetSession(ctx, b.ID)
	must(t, err)
	_, err = s.db.ExecContext(ctx, "DROP TABLE project_memory; DROP TABLE remote_sessions; ALTER TABLE messages DROP COLUMN token_usage; DROP INDEX sessions_provider_resume; PRAGMA user_version=12")
	must(t, err)
	must(t, s.Close())

	migration := migrationV13
	migrationV13 = append(append([]string{}, migration...), "invalid fixture statement")
	_, err = Open(ctx, path)
	migrationV13 = migration
	if err == nil {
		t.Fatal("fixture migration should roll back")
	}
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	var version, indexes int
	must(t, db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version))
	must(t, db.QueryRowContext(ctx, "SELECT COUNT(*) FROM sqlite_master WHERE name='sessions_provider_resume'").Scan(&indexes))
	must(t, db.Close())
	if version != 12 || indexes != 0 {
		t.Fatalf("migration not atomic: %d indexes %d", version, indexes)
	}

	s = openTestStore(t, path)
	afterA, err := s.GetSession(ctx, a.ID)
	must(t, err)
	afterB, err := s.GetSession(ctx, b.ID)
	must(t, err)
	if !reflect.DeepEqual(originalA, afterA) || !reflect.DeepEqual(originalB, afterB) {
		t.Fatal("migration changed existing conversation")
	}
	wantError(t, s.CheckProviderSession(ctx, afterA), ErrProviderSessionOwned)
	wantError(t, s.CheckProviderSession(ctx, afterB), ErrProviderSessionOwned)
	fork, err := s.ForkSession(ctx, ForkInput{SessionID: a.ID})
	must(t, err)
	if fork.ProviderSessionID != "" {
		t.Fatal("fork inherited ambiguous ID")
	}
	forkTurn := startTestTurn(t, s, fork.ID, "new")
	wantError(t, s.SaveProviderSession(ctx, forkTurn.ID, "legacy-shared"), ErrProviderSessionOwned)
	must(t, s.SaveProviderSession(ctx, forkTurn.ID, "fresh-continuation"))
	ordinary := createTestSession(t, s, "third")
	ordinaryTurn := startTestTurn(t, s, ordinary.ID, "new ordinary")
	wantError(t, s.SaveProviderSession(ctx, ordinaryTurn.ID, "fresh-continuation"), ErrProviderSessionOwned)

	plan := explainQuery(t, s, `SELECT 1 FROM sessions WHERE provider=? AND provider_session_id!='' AND lower(provider_session_id)=lower(?) AND id!=?`, []any{"codex", "legacy-shared", a.ID})
	if !strings.Contains(plan, "sessions_provider_resume") {
		t.Fatalf("ownership index not used: %s", plan)
	}
	if errors.Is(s.CheckProviderSession(ctx, fork), ErrProviderSessionOwned) {
		t.Fatal("fresh branch is blocked")
	}
}
