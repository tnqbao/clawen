package agentruntime

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/tokenusage"
)

func TestReportedUsagePersistence(t *testing.T) {
	count := int64(12)
	usage := &tokenusage.Totals{OutputTokens: &count}
	for _, tc := range []struct {
		name   string
		runErr error
		want   *tokenusage.Totals
		status chatstore.Status
	}{
		{"completed", nil, usage, chatstore.StatusCompleted},
		{"failed", errors.New("failed"), nil, chatstore.StatusFailed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := openStore(t, filepath.Join(t.TempDir(), "sessions.sqlite3"))
			events := make(chan Event, 16)
			registry := fakeRegistry{run: func(_ context.Context, _ agentcli.Request, emit func(agentcli.Event)) error {
				emit(agentcli.Event{Kind: agentcli.SessionStarted, SessionID: testProviderSession})
				emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "hello"})
				emit(agentcli.Event{Kind: agentcli.Completed, Usage: usage})
				return tc.runErr
			}}
			service := newService(t, store, registry, func(e Event) { events <- e })
			session := createSession(t, service, "black", t.TempDir())
			turn, err := service.Send(session.ID, "hello")
			if err != nil {
				t.Fatal(err)
			}
			terminal := terminalEvent(t, events, turn.ID)
			messages, err := service.ListMessages(session.ID)
			if err != nil || terminal.Status != tc.status || len(messages) != 2 || !reflect.DeepEqual(messages[1].TokenUsage, tc.want) {
				t.Fatalf("unexpected usage persistence: status=%v messages=%v err=%v", terminal.Status, messages, err)
			}
		})
	}
}
