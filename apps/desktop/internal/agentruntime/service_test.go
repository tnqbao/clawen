package agentruntime

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

const testProviderSession = "a868bc53-6cfe-4c4a-9222-7d7122dcad75"

type fakeRegistry struct {
	run func(context.Context, agentcli.Request, func(agentcli.Event)) error
}

func (f fakeRegistry) Providers() []agentcli.Provider {
	return []agentcli.Provider{
		{ID: agentcli.ProviderID("codex"), Name: "Codex", Installed: true, Enabled: true, Executable: "/private/bin/codex"},
		{ID: agentcli.ProviderID("claude"), Name: "Claude Code", Installed: false, Enabled: true},
	}
}

func (f fakeRegistry) Prepare(req agentcli.Request) (agentcli.RunFunc, error) {
	return func(ctx context.Context, emit func(agentcli.Event)) error {
		return f.run(ctx, req, emit)
	}, nil
}

func openStore(t *testing.T, path string) *chatstore.Store {
	t.Helper()

	store, err := chatstore.Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}

	return store
}

func newService(t *testing.T, store *chatstore.Store, registry Registry, publish func(Event)) *Service {
	t.Helper()

	service, err := New(store, registry, publish)
	if err != nil {
		store.Close()
		t.Fatal(err)
	}

	t.Cleanup(func() {
		if err := service.Close(); err != nil {
			t.Error(err)
		}
	})

	return service
}

func testAgent(t *testing.T, store Store, avatar string) chatstore.Agent {
	t.Helper()

	agents, err := store.ListAgents(context.Background())
	if err != nil {
		t.Fatal(err)
	}

	for _, agent := range agents {
		if agent.Name == avatar {
			return agent
		}
	}

	agent, err := store.CreateAgent(context.Background(), chatstore.AgentInput{Name: avatar, Avatar: avatar, Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}

	return agent
}

func createSession(t *testing.T, service *Service, agent, dir string) chatstore.Session {
	t.Helper()

	identity := testAgent(t, service.store, agent)
	session, err := service.CreateSession(chatstore.SessionInput{
		AgentID: identity.ID, Provider: "codex", WorkingDir: dir, Title: "My task",
	})
	if err != nil {
		t.Fatal(err)
	}

	return session
}

func terminalEvent(t *testing.T, events <-chan Event, turnID string) Event {
	t.Helper()

	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()

	for {
		select {
		case event := <-events:
			if event.TurnID == turnID && event.Kind == EventStatus && event.Status != chatstore.StatusRunning {
				return event
			}
		case <-timer.C:
			t.Fatalf("timed out waiting for terminal event: %s", turnID)
		}
	}
}

func TestStreamingPersistenceAndResume(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.sqlite3")
	store := openStore(t, path)
	events := make(chan Event, 16)
	requests := make(chan agentcli.Request, 2)
	durable := make(chan bool, 4)

	registry := fakeRegistry{run: func(_ context.Context, req agentcli.Request, emit func(agentcli.Event)) error {
		requests <- req
		emit(agentcli.Event{Kind: agentcli.SessionStarted, SessionID: testProviderSession})
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "Hello"})
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: " world"})
		return nil
	}}

	service := newService(t, store, registry, func(event Event) {
		if event.Kind == EventDelta {
			messages, err := store.ListMessages(context.Background(), event.SessionID)
			durable <- err == nil && len(messages) > 0 && strings.HasSuffix(messages[len(messages)-1].Content, event.Delta)
		}

		events <- event
	})

	session := createSession(t, service, "black", t.TempDir())
	first, err := service.Send(session.ID, "first prompt")
	if err != nil {
		t.Fatal(err)
	}

	if first.Assistant.Content != "" {
		t.Fatalf("initial assistant content is not empty: %q", first.Assistant.Content)
	}

	event := terminalEvent(t, events, first.ID)
	if event.Status != chatstore.StatusCompleted || event.AgentID != session.AgentID {
		t.Fatalf("unexpected terminal event: %+v", event)
	}

	for range 2 {
		if !<-durable {
			t.Fatal("delta published before persistence")
		}
	}

	initialRequest := <-requests
	if initialRequest.SessionID != "" || initialRequest.WorkingDirectory != session.WorkingDir {
		t.Fatalf("unexpected first request: %+v", initialRequest)
	}

	messages, err := service.ListMessages(session.ID)
	if err != nil || len(messages) != 2 || messages[1].Content != "Hello world" {
		t.Fatalf("persisted history mismatch: %+v %v", messages, err)
	}

	second, err := service.Send(session.ID, "second prompt")
	if err != nil {
		t.Fatal(err)
	}

	if terminalEvent(t, events, second.ID).Status != chatstore.StatusCompleted {
		t.Fatal("second turn did not complete")
	}

	if req := <-requests; req.SessionID != testProviderSession {
		t.Fatalf("native session not resumed: %+v", req)
	}

	if err := service.Close(); err != nil {
		t.Fatal(err)
	}

	reopened := openStore(t, path)
	defer reopened.Close()

	history, err := reopened.ListMessages(context.Background(), session.ID)
	if err != nil || len(history) != 4 || history[3].Content != "Hello world" {
		t.Fatalf("history after reopen: %+v, %v", history, err)
	}

	current, err := reopened.GetSession(context.Background(), session.ID)
	if err != nil || current.ProviderSessionID != testProviderSession || current.Status != chatstore.StatusCompleted {
		t.Fatalf("session after reopen: %+v, %v", current, err)
	}
}

func TestParallelSessionsAndCancellation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.sqlite3")
	store := openStore(t, path)
	events := make(chan Event, 32)
	started := make(chan agentcli.Request, 2)

	registry := fakeRegistry{run: func(ctx context.Context, req agentcli.Request, emit func(agentcli.Event)) error {
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "partial"})
		started <- req
		<-ctx.Done()
		return ctx.Err()
	}}

	service := newService(t, store, registry, func(event Event) { events <- event })
	dir := t.TempDir()
	firstSession := createSession(t, service, "cat4", dir)
	secondSession := createSession(t, service, "cat4", dir)

	first, err := service.Send(firstSession.ID, "one")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := service.Send(firstSession.ID, "overlap"); !errors.Is(err, ErrBusy) {
		t.Fatalf("duplicate send: %v", err)
	}

	second, err := service.Send(secondSession.ID, "two")
	if err != nil {
		t.Fatal(err)
	}

	for range 2 {
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			t.Fatal("sessions did not run concurrently")
		}
	}

	if err := service.Cancel(firstSession.ID); err != nil {
		t.Fatal(err)
	}

	if event := terminalEvent(t, events, first.ID); event.Status != chatstore.StatusCancelled {
		t.Fatalf("cancel status: %+v", event)
	}

	stillRunning, err := store.GetSession(context.Background(), secondSession.ID)
	if err != nil || stillRunning.Status != chatstore.StatusRunning {
		t.Fatalf("other session should stay running: %+v %v", stillRunning, err)
	}

	if err := service.Close(); err != nil {
		t.Fatal(err)
	}

	reopened := openStore(t, path)
	defer reopened.Close()

	history, err := reopened.ListMessages(context.Background(), secondSession.ID)
	if err != nil || len(history) != 2 || history[1].TurnID != second.ID ||
		history[1].Content != "partial" || history[1].Status != chatstore.StatusCancelled {
		t.Fatalf("shutdown cancellation was not persisted: %+v %v", history, err)
	}
}

func TestRecoverInterrupted(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.sqlite3")
	store := openStore(t, path)
	ctx := context.Background()

	identity := testAgent(t, store, "black")
	session, err := store.CreateSession(ctx, chatstore.SessionInput{
		AgentID: identity.ID, Provider: "codex", WorkingDir: t.TempDir(), Title: "Interrupted",
	})
	if err != nil {
		t.Fatal(err)
	}

	turn, err := store.StartTurn(ctx, session.ID, "recover this")
	if err != nil {
		t.Fatal(err)
	}

	if err := store.AppendAssistant(ctx, turn.ID, "saved partial"); err != nil {
		t.Fatal(err)
	}

	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	service := newService(t, openStore(t, path), fakeRegistry{}, nil)
	sessions, err := service.ListSessions(identity.ID)
	if err != nil || len(sessions) != 1 || sessions[0].Status != chatstore.StatusInterrupted {
		t.Fatalf("recovered sessions: %+v, %v", sessions, err)
	}

	history, err := service.ListMessages(session.ID)
	if err != nil || len(history) != 2 || history[1].Status != chatstore.StatusInterrupted ||
		history[1].Content != "saved partial" {
		t.Fatalf("interrupted response missing: %+v, %v", history, err)
	}
}

func TestFailureCannotLeakProviderError(t *testing.T) {
	store := openStore(t, filepath.Join(t.TempDir(), "sessions.sqlite3"))
	events := make(chan Event, 8)
	const secret = "Private token abc123"

	registry := fakeRegistry{run: func(_ context.Context, _ agentcli.Request, emit func(agentcli.Event)) error {
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "partial"})
		return errors.New(secret)
	}}

	service := newService(t, store, registry, func(event Event) { events <- event })
	session := createSession(t, service, "orange", t.TempDir())
	turn, err := service.Send(session.ID, "do work")
	if err != nil {
		t.Fatal(err)
	}

	event := terminalEvent(t, events, turn.ID)
	if event.Status != chatstore.StatusFailed || event.Error != providerFailure ||
		strings.Contains(event.Error, secret) {
		t.Fatalf("unsanitized failure event: %+v", event)
	}

	history, err := service.ListMessages(session.ID)
	if err != nil || len(history) != 2 || history[1].Error != providerFailure {
		t.Fatalf("failure history mismatch: %+v, %v", history, err)
	}
}

func TestResponseLimit(t *testing.T) {
	store := openStore(t, filepath.Join(t.TempDir(), "sessions.sqlite3"))
	events := make(chan Event, 8)

	registry := fakeRegistry{run: func(_ context.Context, _ agentcli.Request, emit func(agentcli.Event)) error {
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "partial"})
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: strings.Repeat("x", MaxResponseBytes)})
		return nil
	}}

	service := newService(t, store, registry, func(event Event) { events <- event })
	session := createSession(t, service, "orange", t.TempDir())
	turn, err := service.Send(session.ID, "do work")
	if err != nil {
		t.Fatal(err)
	}

	event := terminalEvent(t, events, turn.ID)
	if event.Status != chatstore.StatusFailed || event.Error != responseLimit {
		t.Fatalf("limit not enforced: %+v", event)
	}

	history, err := service.ListMessages(session.ID)
	if err != nil || len(history) != 2 || history[1].Content != "partial" {
		t.Fatalf("partial persisted history mismatch: %+v, %v", history, err)
	}
}

func TestValidation(t *testing.T) {
	store := openStore(t, filepath.Join(t.TempDir(), "sessions.sqlite3"))
	service := newService(t, store, fakeRegistry{}, nil)
	picked := t.TempDir()
	identity := testAgent(t, store, "black")

	cases := []struct {
		name  string
		input chatstore.SessionInput
		want  error
	}{
		{
			name: "agent", input: chatstore.SessionInput{AgentID: "missing", Provider: "codex", WorkingDir: picked},
			want: ErrAgent,
		},
		{
			name: "provider", input: chatstore.SessionInput{AgentID: identity.ID, Provider: "shell", WorkingDir: picked},
			want: ErrProvider,
		},
		{
			name: "not installed", input: chatstore.SessionInput{AgentID: identity.ID, Provider: "claude", WorkingDir: picked},
			want: ErrNotInstalled,
		},
		{
			name: "relative directory", input: chatstore.SessionInput{AgentID: identity.ID, Provider: "codex", WorkingDir: "."},
			want: ErrWorkspace,
		},
		{
			name: "missing directory", input: chatstore.SessionInput{
				AgentID: identity.ID, Provider: "codex", WorkingDir: filepath.Join(picked, "missing"),
			},
			want: ErrWorkspace,
		},
		{
			name: "long title", input: chatstore.SessionInput{
				AgentID: identity.ID, Provider: "codex", WorkingDir: picked, Title: strings.Repeat("x", maxTitleBytes+1),
			},
			want: ErrTitle,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := service.CreateSession(tc.input); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}

	session := createSession(t, service, "black", picked)

	for _, prompt := range []string{" ", strings.Repeat("x", MaxPromptBytes+1)} {
		if _, err := service.Send(session.ID, prompt); !errors.Is(err, ErrPrompt) {
			t.Fatalf("invalid prompt accepted: %v", err)
		}
	}

	if _, err := service.Send("missing", "prompt"); !errors.Is(err, ErrSession) {
		t.Fatalf("unknown session: %v", err)
	}
}

func TestCapacity(t *testing.T) {
	store := openStore(t, filepath.Join(t.TempDir(), "sessions.sqlite3"))
	registry := fakeRegistry{run: func(ctx context.Context, _ agentcli.Request, _ func(agentcli.Event)) error {
		<-ctx.Done()
		return ctx.Err()
	}}

	service := newService(t, store, registry, nil)
	dir := t.TempDir()

	for range MaxConcurrentRuns {
		session := createSession(t, service, "black", dir)
		if _, err := service.Send(session.ID, "run"); err != nil {
			t.Fatal(err)
		}
	}

	excess := createSession(t, service, "orange", dir)
	if _, err := service.Send(excess.ID, "run"); !errors.Is(err, ErrCapacity) {
		t.Fatalf("run limit not enforced: %v", err)
	}
}
