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

func completedForkTurn(t *testing.T, s *Store, id, prompt, response string) Turn {
	t.Helper()
	ctx := context.Background()
	turn := startTestTurn(t, s, id, prompt)
	must(t, s.AppendAssistant(ctx, turn.ID, response))
	must(t, s.FinishTurn(ctx, turn.ID, StatusCompleted, ""))
	return turn
}

func TestForkTranscriptAndProviderIndependence(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	s := openTestStore(t, path)
	source := createTestSession(t, s, "black")
	_, err := s.SetSessionModelOptions(ctx, source.ID, "gpt-5.6", "high")
	must(t, err)
	first := startTestTurn(t, s, source.ID, "Xin chào 🐈")
	must(t, s.AppendAssistant(ctx, first.ID, "Kết quả ♥"))
	must(t, s.SaveProviderSession(ctx, first.ID, "source-provider"))
	must(t, s.SaveToolActivity(ctx, first.ID, "tool-1", "command", "completed", "terminal", 100, 101))
	must(t, s.FinishTurn(ctx, first.ID, StatusCompleted, ""))
	second := completedForkTurn(t, s, source.ID, "next", "answer")
	original, err := s.GetSession(ctx, source.ID)
	must(t, err)
	originalMessages, err := s.ListMessages(ctx, source.ID)
	must(t, err)

	for _, tc := range []struct {
		boundary string
		mode     ForkMode
		count    int
	}{
		{"", "duplicate", 4},
		{first.Assistant.ID, "branch", 2},
		{second.User.ID, "branch", 2},
		{first.User.ID, "branch", 0},
	} {
		fork, err := s.ForkSession(ctx, ForkInput{SessionID: source.ID, ThroughMessageID: tc.boundary})
		must(t, err)
		if fork.ID == source.ID || fork.ProviderSessionID != "" || fork.ForkMode != tc.mode || fork.ForkContextMode != ForkContextMode || fork.ForkSourceSessionID != source.ID || fork.ForkSourceMessageID != tc.boundary || fork.Model != "gpt-5.6" || fork.Effort != "high" {
			t.Fatalf("unexpected fork: %+v", fork)
		}
		messages, err := s.ListMessages(ctx, fork.ID)
		must(t, err)
		if len(messages) != tc.count {
			t.Fatalf("bad boundary: got %d, want %d", len(messages), tc.count)
		}
		for i, m := range messages {
			old := originalMessages[i]
			if m.ID == old.ID || m.TurnID == old.TurnID || m.SessionID != fork.ID || m.Content != old.Content || m.Role != old.Role || m.Sequence != old.Sequence || m.Model != old.Model || m.Effort != old.Effort {
				t.Fatalf("invalid copied message: %+v", m)
			}
			if i%2 == 1 && m.TurnID != messages[i-1].TurnID {
				t.Fatal("broken paired turn")
			}
		}
		tools, err := s.ListToolActivity(ctx, fork.ID)
		must(t, err)
		if len(tools) != 0 {
			t.Fatal("tool history was copied")
		}
		saved, err := s.GetSession(ctx, fork.ID)
		must(t, err)
		if !reflect.DeepEqual(fork, saved) {
			t.Fatalf("fork provenance not persisted: %+v", saved)
		}
		if tc.count == 4 {
			must(t, s.Close())
			s = openTestStore(t, path)
			next := startTestTurn(t, s, fork.ID, "different continuation")
			wantError(t, s.SaveProviderSession(ctx, next.ID, "source-provider"), ErrProviderSessionOwned)
			must(t, s.SaveProviderSession(ctx, next.ID, "independent-provider"))
			must(t, s.FinishTurn(ctx, next.ID, StatusCompleted, ""))
			saved, err := s.GetSession(ctx, fork.ID)
			must(t, err)
			if saved.ProviderSessionID != "independent-provider" {
				t.Fatal("fork failed independent resume")
			}
		}
	}
	now, err := s.GetSession(ctx, source.ID)
	must(t, err)
	messages, err := s.ListMessages(ctx, source.ID)
	must(t, err)
	if !reflect.DeepEqual(original, now) || !reflect.DeepEqual(originalMessages, messages) {
		t.Fatal("source mutated")
	}
}

func TestForkRejectsPartialAndRollsBack(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, filepath.Join(t.TempDir(), "history.sqlite"))
	source := createTestSession(t, s, "black")
	first := completedForkTurn(t, s, source.ID, "one", "answer")
	running := startTestTurn(t, s, source.ID, "two")
	_, err := s.ForkSession(ctx, ForkInput{SessionID: source.ID})
	wantError(t, err, ErrForkUnavailable)
	must(t, s.FinishTurn(ctx, running.ID, StatusFailed, "some failure"))
	_, err = s.ForkSession(ctx, ForkInput{SessionID: source.ID, ThroughMessageID: first.Assistant.ID})
	wantError(t, err, ErrForkUnavailable)
	completedForkTurn(t, s, source.ID, "three", "answer")
	_, err = s.ForkSession(ctx, ForkInput{SessionID: source.ID})
	wantError(t, err, ErrForkBoundary)
	_, err = s.ForkSession(ctx, ForkInput{SessionID: source.ID, ThroughMessageID: running.User.ID})
	wantError(t, err, ErrForkBoundary)
	_, err = s.ForkSession(ctx, ForkInput{SessionID: source.ID, ThroughMessageID: "foreign"})
	wantError(t, err, ErrForkBoundary)

	// Abort after a session is inserted, before the first copied message.
	_, err = s.db.ExecContext(ctx, `CREATE TRIGGER fail_fork BEFORE INSERT ON messages WHEN
	EXISTS(SELECT 1 FROM session_forks WHERE session_id=NEW.session_id)
	BEGIN SELECT RAISE(ABORT,'fixture failure'); END`)
	must(t, err)
	_, err = s.ForkSession(ctx, ForkInput{SessionID: source.ID, ThroughMessageID: first.Assistant.ID})
	if err == nil {
		t.Fatal("expected copy failure")
	}
	sessions, err := s.ListSessions(ctx, "")
	must(t, err)
	if len(sessions) != 1 {
		t.Fatal("rollback left a clone")
	}
	_, err = s.db.ExecContext(ctx, "DROP TRIGGER fail_fork")
	must(t, err)
	_, err = s.ForkSession(ctx, ForkInput{SessionID: source.ID, ThroughMessageID: first.Assistant.ID})
	must(t, err)
}

func TestForkRejectsTeamManagedAndConcurrentActiveSource(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	s := openTestStore(t, path)
	source := createTestSession(t, s, "black")
	completedForkTurn(t, s, source.ID, "one", "answer")
	// A legacy team-managed transcript must never detach, regardless of state.
	_, err := s.db.ExecContext(ctx, "UPDATE sessions SET team_managed=1 WHERE id=?", source.ID)
	must(t, err)
	_, err = s.ForkSession(ctx, ForkInput{SessionID: source.ID})
	wantError(t, err, ErrForkUnavailable)
	_, err = s.db.ExecContext(ctx, "UPDATE sessions SET team_managed=0 WHERE id=?", source.ID)
	must(t, err)
	s2 := openTestStore(t, path)
	var wg sync.WaitGroup
	wg.Add(2)
	var fork Session
	var forkErr, startErr error
	go func() { defer wg.Done(); fork, forkErr = s.ForkSession(ctx, ForkInput{SessionID: source.ID}) }()
	go func() { defer wg.Done(); _, startErr = s2.StartTurn(ctx, source.ID, "now running") }()
	wg.Wait()
	must(t, startErr)
	if forkErr == nil {
		m, err := s.ListMessages(ctx, fork.ID)
		must(t, err)
		if len(m) != 2 || m[1].Status != StatusCompleted {
			t.Fatal("copied active turn")
		}
	} else if !errors.Is(forkErr, ErrForkUnavailable) {
		t.Fatalf("unexpected race error: %v", forkErr)
	}
}

func TestForkMigrationPreservesHistory(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "v11.sqlite")
	s := openTestStore(t, path)
	source := createTestSession(t, s, "black")
	completedForkTurn(t, s, source.ID, "one", "answer")
	original, err := s.GetSession(ctx, source.ID)
	must(t, err)
	messages, err := s.ListMessages(ctx, source.ID)
	must(t, err)
	_, err = s.db.ExecContext(ctx, "DROP TABLE project_memory; DROP TABLE remote_sessions; ALTER TABLE messages DROP COLUMN token_usage; DROP INDEX sessions_provider_resume; DROP TABLE session_forks; PRAGMA user_version=11")
	must(t, err)
	must(t, s.Close())
	s = openTestStore(t, path)
	saved, err := s.GetSession(ctx, source.ID)
	must(t, err)
	savedMessages, err := s.ListMessages(ctx, source.ID)
	must(t, err)
	if !reflect.DeepEqual(original, saved) || !reflect.DeepEqual(messages, savedMessages) {
		t.Fatal("migration affected old history")
	}
	_, err = s.ForkSession(ctx, ForkInput{SessionID: source.ID})
	must(t, err)
	// Reopening confirms the version was durably upgraded.
	must(t, s.Close())
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	defer db.Close()
	var version int
	must(t, db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version))
	if version != schemaVersion {
		t.Fatalf("invalid version %d", version)
	}
}

func TestForkContextBounded(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, filepath.Join(t.TempDir(), "history.sqlite"))
	source := createTestSession(t, s, "black")
	completedForkTurn(t, s, source.ID, "very old", strings.Repeat("🐈", ForkContextBytes))
	completedForkTurn(t, s, source.ID, "newest Unicode 🔥", "reply")
	fork, err := s.ForkSession(ctx, ForkInput{SessionID: source.ID})
	must(t, err)
	messages, err := s.ListMessages(ctx, fork.ID)
	must(t, err)
	history, err := s.ReadForkContext(ctx, fork.ID)
	must(t, err)
	text, truncated := history.Transcript, history.Truncated
	if len(messages) != 4 || !fork.ForkContextTruncated || !truncated || !strings.Contains(text, "newest Unicode 🔥") || strings.Contains(text, "very old") || len(text) > ForkContextBytes {
		t.Fatalf("bounded context mismatch: size %d truncated %t %t", len(text), truncated, fork.ForkContextTruncated)
	}
}

func TestForkRejectsPendingLinkedTeamRun(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "history.sqlite"))
	source, err := f.store.CreateSession(ctx, SessionInput{AgentID: f.lead.ID, Provider: f.lead.Provider, WorkspaceID: f.workspace.ID})
	must(t, err)
	completedForkTurn(t, f.store, source.ID, "one", "answer")
	run := f.propose(t)
	_, err = f.store.db.ExecContext(ctx, "UPDATE team_runs SET source_session_id=? WHERE id=?", source.ID, run.Run.ID)
	must(t, err)
	_, err = f.store.ForkSession(ctx, ForkInput{SessionID: source.ID})
	wantError(t, err, ErrForkUnavailable)

	// Blocked tasks aggregate to a failed, still-retryable run. Neither may detach.
	_, err = f.store.db.ExecContext(ctx, "UPDATE team_tasks SET status='blocked' WHERE run_id=? AND position=1", run.Run.ID)
	must(t, err)
	_, err = f.store.db.ExecContext(ctx, "UPDATE team_runs SET status='failed' WHERE id=?", run.Run.ID)
	must(t, err)
	_, err = f.store.ForkSession(ctx, ForkInput{SessionID: source.ID})
	wantError(t, err, ErrForkUnavailable)

	_, err = f.store.db.ExecContext(ctx, "UPDATE team_runs SET status='rejected' WHERE id=?", run.Run.ID)
	must(t, err)
	fork, err := f.store.ForkSession(ctx, ForkInput{SessionID: source.ID})
	must(t, err)
	var count int
	must(t, f.store.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM team_runs WHERE source_session_id=?", fork.ID).Scan(&count))
	if count != 0 {
		t.Fatal("team run linked to copied chat")
	}
}

func TestForkMetadataListQueriesUseIndexes(t *testing.T) {
	s := openTestStore(t, filepath.Join(t.TempDir(), "history.sqlite"))
	for _, q := range []struct {
		filter string
		args   []any
		index  string
	}{
		{"", nil, "sessions_updated"},
		{" WHERE agent_id=?", []any{"black"}, "sessions_agent_updated"},
	} {
		plan := explainQuery(t, s, "SELECT "+forkReadColumns+forkReadJoin+q.filter+" ORDER BY sessions.updated_at DESC,sessions.id", q.args)
		if !strings.Contains(plan, q.index) || !strings.Contains(plan, "team_runs_source_session") || strings.Contains(plan, "TEMP B-TREE") {
			t.Fatalf("expected indexed list: %s", plan)
		}
	}
}

func TestForkContextBoundsRecentTurnsAndUnicodeTitle(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, filepath.Join(t.TempDir(), "history.sqlite"))
	source := createTestSession(t, s, "black")
	_, err := s.db.ExecContext(ctx, "UPDATE sessions SET title=? WHERE id=?", strings.Repeat("猫", maxTitleRunes), source.ID)
	must(t, err)
	completedForkTurn(t, s, source.ID, "oldest-visible", "old reply")
	for range maxInheritedTurns {
		completedForkTurn(t, s, source.ID, "new", "response")
	}

	fork, err := s.ForkSession(ctx, ForkInput{SessionID: source.ID})
	must(t, err)
	if !fork.ForkContextTruncated || !strings.HasSuffix(fork.Title, " (duplicate)") || len([]rune(fork.Title)) > maxTitleRunes {
		t.Fatalf("bounded metadata wrong: %+v", fork)
	}
	history, err := s.ReadForkContext(ctx, fork.ID)
	must(t, err)
	if !history.Truncated || !history.HasHistory || strings.Contains(history.Transcript, "oldest-visible") || len(history.Transcript) > ForkContextBytes {
		t.Fatalf("unexpected context: size=%d truncated=%t", len(history.Transcript), history.Truncated)
	}
	var count int
	must(t, s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM messages WHERE session_id=?", fork.ID).Scan(&count))
	if count != 2*(maxInheritedTurns+1) {
		t.Fatalf("full local clone unexpectedly truncated: %d", count)
	}
}
