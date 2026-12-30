package chatstore

import (
	"context"
	"path/filepath"
	"reflect"
	"testing"

	"gauas.local/clawen/internal/tokenusage"
)

func TestTokenUsageRoundTrip(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "usage.sqlite")
	s := openTestStore(t, path)
	session := createTestSession(t, s, "black")

	turn, err := s.StartTurn(ctx, session.ID, "report usage")
	must(t, err)
	input, cached, output := int64(200), int64(100), int64(0)
	usage := &tokenusage.Totals{
		InputTokens: &input, CacheReadInputTokens: &cached,
		OutputTokens: &output, InputIncludesCache: true,
	}
	wantError(t, s.FinishTurnWithUsage(ctx, turn.ID, StatusFailed, "", usage), ErrInvalid)
	must(t, s.FinishTurnWithUsage(ctx, turn.ID, StatusCompleted, "", usage))
	wantError(t, s.FinishTurnWithUsage(ctx, turn.ID, StatusCompleted, "", usage), ErrConflict)

	next, err := s.StartTurn(ctx, session.ID, "no usage")
	must(t, err)
	must(t, s.FinishTurn(ctx, next.ID, StatusCompleted, ""))
	must(t, s.Close())

	reopened := openTestStore(t, path)
	messages, err := reopened.ListMessages(ctx, session.ID)
	must(t, err)
	if len(messages) != 4 || messages[0].TokenUsage != nil || !reflect.DeepEqual(messages[1].TokenUsage, usage) || messages[2].TokenUsage != nil || messages[3].TokenUsage != nil {
		t.Fatalf("incorrect usage associations: %+v", messages)
	}

	message, err := reopened.TeamAssistantTurn(ctx, session.ID, turn.ID)
	must(t, err)
	if !reflect.DeepEqual(message.TokenUsage, usage) {
		t.Fatal("assistant projection lost terminal usage")
	}
}

func TestUsageMigrationAndForkDoNotInventCounts(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "v13.sqlite")
	s := openTestStore(t, path)
	session := createTestSession(t, s, "black")
	turn, err := s.StartTurn(ctx, session.ID, "legacy")
	must(t, err)
	must(t, s.FinishTurn(ctx, turn.ID, StatusCompleted, ""))
	_, err = s.db.ExecContext(ctx, "DROP TABLE project_memory; DROP TABLE remote_sessions; ALTER TABLE messages DROP COLUMN token_usage; PRAGMA user_version=13")
	must(t, err)
	must(t, s.Close())

	s = openTestStore(t, path)
	old, err := s.ListMessages(ctx, session.ID)
	must(t, err)
	if len(old) != 2 || old[1].TokenUsage != nil {
		t.Fatal("historical usage was invented")
	}

	turn, err = s.StartTurn(ctx, session.ID, "new")
	must(t, err)
	output := int64(12)
	usage := &tokenusage.Totals{OutputTokens: &output}
	must(t, s.FinishTurnWithUsage(ctx, turn.ID, StatusCompleted, "", usage))

	fork, err := s.ForkSession(ctx, ForkInput{SessionID: session.ID})
	must(t, err)
	copies, err := s.ListMessages(ctx, fork.ID)
	must(t, err)
	if len(copies) != 4 || copies[3].TokenUsage != nil {
		t.Fatal("fork copied usage evidence into another conversation")
	}
}
