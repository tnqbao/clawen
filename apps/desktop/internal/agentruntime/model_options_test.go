package agentruntime

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"gauas.local/clawen/internal/agentcli"
)

type modelTestRegistry struct{ fakeRegistry }

func (m modelTestRegistry) ModelCapabilities(id agentcli.ProviderID) agentcli.ModelCapabilities {
	return agentcli.ModelCapabilities{Provider: id, Models: []agentcli.ModelChoice{{ID: "gpt-test", Efforts: []string{"low", "high"}}}}
}

func TestModelSelectionSnapshotAndResume(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "model.sqlite")
	store := openStore(t, path)
	events := make(chan Event, 16)
	requests := make(chan agentcli.Request, 2)
	release := make(chan struct{}, 2)
	registry := modelTestRegistry{fakeRegistry{run: func(_ context.Context, req agentcli.Request, emit func(agentcli.Event)) error {
		requests <- req
		<-release
		emit(agentcli.Event{Kind: agentcli.SessionStarted, SessionID: testProviderSession})
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "fixture"})
		emit(agentcli.Event{Kind: agentcli.Completed, SessionID: testProviderSession})
		return nil
	}}}
	service := newService(t, store, registry, func(event Event) { events <- event })
	session := createSession(t, service, "black", t.TempDir())
	if _, err := service.SetSessionModelOptions(session.ID, "gpt-test", "unsupported"); !errors.Is(err, ErrModelOptions) {
		t.Fatalf("expected invalid effort: %v", err)
	}
	if _, err := service.SetSessionModelOptions(session.ID, "gpt-test", "high"); err != nil {
		t.Fatal(err)
	}
	turn, err := service.Send(session.ID, "hello")
	if err != nil {
		t.Fatal(err)
	}
	req := <-requests
	if req.Model != "gpt-test" || req.Effort != "high" || req.SessionID != "" || turn.User.Model != req.Model || turn.Assistant.Effort != req.Effort {
		t.Fatalf("request and turn mismatch: %+v %+v", req, turn)
	}
	if _, err := service.SetSessionModelOptions(session.ID, "gpt-test", "low"); !errors.Is(err, ErrBusy) {
		t.Fatalf("busy mutation: %v", err)
	}
	release <- struct{}{}
	terminalEvent(t, events, turn.ID)
	if _, err := service.SetSessionModelOptions(session.ID, "", ""); !errors.Is(err, ErrModelResume) {
		t.Fatalf("resume reset: %v", err)
	}
	next, err := service.Send(session.ID, "continue")
	if err != nil {
		t.Fatal(err)
	}
	req = <-requests
	if req.SessionID != testProviderSession || req.Model != "gpt-test" || req.Effort != "high" {
		t.Fatalf("resume changed options: %+v", req)
	}
	release <- struct{}{}
	terminalEvent(t, events, next.ID)
	history, err := store.ListMessages(ctx, session.ID)
	if err != nil || len(history) != 4 {
		t.Fatalf("history: %v %+v", err, history)
	}
	for _, m := range history {
		if m.Model != "gpt-test" || m.Effort != "high" {
			t.Fatalf("historical selection missing: %+v", m)
		}
	}
}
