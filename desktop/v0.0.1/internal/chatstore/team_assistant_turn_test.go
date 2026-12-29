package chatstore

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestTeamAssistantTurnReadsOnlyExactTerminalResult(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, filepath.Join(t.TempDir(), "chat.db"))
	session := createTestSession(t, store, "worker")
	other := createTestSession(t, store, "other")
	first := startTestTurn(t, store, session.ID, "earlier")
	must(t, store.AppendAssistant(ctx, first.ID, "earlier-result"))
	must(t, store.FinishTurn(ctx, first.ID, StatusCompleted, ""))

	turn := startTestTurn(t, store, session.ID, strings.Repeat("private prompt ", 4000))
	result := strings.Repeat("partial result ", 20000)
	must(t, store.AppendAssistant(ctx, turn.ID, result))
	for range 3 {
		got, err := store.TeamAssistantTurn(ctx, session.ID, turn.ID)
		must(t, err)
		if got.ID != turn.Assistant.ID || got.Role != RoleAssistant || got.Status != StatusRunning || got.Content != "" || got.Error != "" {
			t.Fatalf("running poll leaked streaming content or selected wrong row: id=%s status=%s bytes=%d", got.ID, got.Status, len(got.Content))
		}
	}

	for _, pair := range [][2]string{{other.ID, turn.ID}, {session.ID, "unknown"}, {session.ID, turn.User.ID}} {
		_, err := store.TeamAssistantTurn(ctx, pair[0], pair[1])
		wantError(t, err, ErrNotFound)
	}
	must(t, store.AppendAssistant(ctx, turn.ID, "end"))
	must(t, store.FinishTurn(ctx, turn.ID, StatusCompleted, ""))
	got, err := store.TeamAssistantTurn(ctx, session.ID, turn.ID)
	must(t, err)
	if got.Content != result+"end" || got.Status != StatusCompleted {
		t.Fatal("did not return the exact complete response")
	}
	history, err := store.ListMessages(ctx, session.ID)
	must(t, err)
	if len(history) != 4 || history[3] != got || history[2].Content == "" {
		t.Fatal("polling changed or omitted transcript data")
	}

	for _, status := range []Status{StatusFailed, StatusCancelled, StatusInterrupted} {
		failed := startTestTurn(t, store, session.ID, "new prompt")
		must(t, store.AppendAssistant(ctx, failed.ID, "partial"))
		must(t, store.FinishTurn(ctx, failed.ID, status, "sanitized error"))
		got, err := store.TeamAssistantTurn(ctx, session.ID, failed.ID)
		must(t, err)
		if got.Status != status || got.Content != "partial" || got.Error != "sanitized error" {
			t.Fatalf("lost terminal evidence: %+v", got)
		}
	}
}

func TestTeamAssistantTurnUsesUniqueTurnRoleIndex(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t, filepath.Join(t.TempDir(), "chat.db"))
	rows, err := store.db.QueryContext(ctx, "EXPLAIN QUERY PLAN "+teamAssistantTurnQuery,
		StatusRunning, StatusRunning, "session", "turn", RoleAssistant)
	must(t, err)
	defer rows.Close()

	indexed := false
	for rows.Next() {
		var id, parent, unused int
		var detail string
		must(t, rows.Scan(&id, &parent, &unused, &detail))
		if strings.Contains(detail, "SEARCH messages USING INDEX") && strings.Contains(detail, "(turn_id=? AND role=?)") {
			indexed = true
		}
	}
	must(t, rows.Err())
	if !indexed {
		t.Fatal("assistant poll did not use unique turn-role index")
	}
}
