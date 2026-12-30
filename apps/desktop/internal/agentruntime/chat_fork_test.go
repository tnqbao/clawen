package agentruntime

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

func TestForkRuntimeStartsFreshThenResumesOwnProvider(t *testing.T) {
	const forkProviderID = "f2c1fbab-0edf-4481-8405-6dad31cb4b95"
	store := openStore(t, filepath.Join(t.TempDir(), "history.sqlite"))
	requests := make(chan agentcli.Request, 4)
	events := make(chan Event, 32)
	registry := fakeRegistry{run: func(_ context.Context, req agentcli.Request, emit func(agentcli.Event)) error {
		requests <- req
		id := testProviderSession
		if strings.Contains(req.Prompt, "Inherited transcript") || req.SessionID == forkProviderID {
			id = forkProviderID
		}
		emit(agentcli.Event{Kind: agentcli.SessionStarted, SessionID: id})
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "answer"})
		return nil
	}}
	service := newService(t, store, registry, func(e Event) { events <- e })
	source := createSession(t, service, "black", t.TempDir())
	first, err := service.Send(source.ID, "Ký ức 🐈")
	if err != nil {
		t.Fatal(err)
	}
	terminalEvent(t, events, first.ID)
	<-requests
	clone, err := service.ForkSession(chatstore.ForkInput{SessionID: source.ID})
	if err != nil {
		t.Fatal(err)
	}
	turn, err := service.Send(clone.ID, "New question")
	if err != nil {
		t.Fatal(err)
	}
	event := terminalEvent(t, events, turn.ID)
	req := <-requests
	if event.Status != chatstore.StatusCompleted || req.SessionID != "" || !strings.Contains(req.Prompt, "Ký ức 🐈") || !strings.Contains(req.Prompt, "New user message:\nNew question") || turn.User.Content != "New question" {
		t.Fatalf("fresh request or local user content incorrect: %+v", req)
	}
	next, err := service.Send(clone.ID, "Follow up")
	if err != nil {
		t.Fatal(err)
	}
	terminalEvent(t, events, next.ID)
	req = <-requests
	if req.SessionID != forkProviderID || strings.Contains(req.Prompt, "Inherited transcript") {
		t.Fatalf("not resuming its own provider: %+v", req)
	}
	sourceAfter, err := store.GetSession(context.Background(), source.ID)
	if err != nil || sourceAfter.ProviderSessionID != testProviderSession {
		t.Fatal("source resume changed")
	}
}
