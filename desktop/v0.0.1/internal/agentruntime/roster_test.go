package agentruntime

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

func TestAgentConfigurationAppliedWithoutChangingStoredPrompt(t *testing.T) {
	store := openStore(t, filepath.Join(t.TempDir(), "sessions.sqlite3"))
	requests := make(chan agentcli.Request, 2)
	events := make(chan Event, 16)
	registry := fakeRegistry{run: func(_ context.Context, request agentcli.Request, emit func(agentcli.Event)) error {
		requests <- request
		emit(agentcli.Event{Kind: agentcli.SessionStarted, SessionID: testProviderSession})
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "result"})
		return nil
	}}

	service := newService(t, store, registry, func(event Event) { events <- event })
	input := chatstore.AgentInput{
		Name: "Configured", Avatar: "orange", Purpose: "Review", Persona: "Concise", Provider: "codex",
	}
	agent, err := service.CreateAgent(input)
	if err != nil {
		t.Fatal(err)
	}

	session, err := service.CreateSession(chatstore.SessionInput{
		AgentID: agent.ID, WorkingDir: t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}

	if session.Provider != "codex" || session.AgentID != agent.ID {
		t.Fatalf("configured provider or independent identity lost: %+v", session)
	}

	first, err := service.Send(session.ID, "First question")
	if err != nil {
		t.Fatal(err)
	}

	terminalEvent(t, events, first.ID)
	request := <-requests
	if !strings.Contains(request.Prompt, "Purpose: Review") ||
		!strings.Contains(request.Prompt, "Persona: Concise") ||
		!strings.HasSuffix(request.Prompt, "User request:\nFirst question") {
		t.Fatalf("configuration missing: %+v", request)
	}

	input.Persona = "Detailed"
	if _, err = service.UpdateAgent(agent.ID, input); err != nil {
		t.Fatal(err)
	}

	second, err := service.Send(session.ID, "Follow-up")
	if err != nil {
		t.Fatal(err)
	}

	terminalEvent(t, events, second.ID)
	request = <-requests
	if request.SessionID != testProviderSession ||
		!strings.Contains(request.Prompt, "Persona: Detailed") ||
		!strings.HasSuffix(request.Prompt, "User request:\nFollow-up") {
		t.Fatalf("updated configuration or resume missing: %+v", request)
	}

	history, err := service.ListMessages(session.ID)
	if err != nil || len(history) != 4 ||
		history[0].Content != "First question" || history[2].Content != "Follow-up" {
		t.Fatalf("stored original requests changed: %+v %v", history, err)
	}
}
