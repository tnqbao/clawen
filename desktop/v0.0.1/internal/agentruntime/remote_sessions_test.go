package agentruntime

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/tokenusage"
	"gauas.local/clawen/internal/workspacehost"
)

type remoteFixtureRegistry struct {
	calls    int
	requests []agentcli.RemoteRequest
	wait     bool
}

func (f *remoteFixtureRegistry) Providers() []agentcli.Provider {
	panic("local discovery called on remote workspace")
}
func (f *remoteFixtureRegistry) Prepare(agentcli.Request) (agentcli.RunFunc, error) {
	panic("local provider invoked on remote workspace")
}
func (f *remoteFixtureRegistry) DiscoverRemoteProviders(context.Context, workspacehost.Target) ([]agentcli.Provider, error) {
	return []agentcli.Provider{{ID: agentcli.Codex, Name: "Codex", Installed: true, Enabled: true, AuthStatus: agentcli.AuthNotChecked}}, nil
}
func (f *remoteFixtureRegistry) PrepareRemote(target workspacehost.Target, req agentcli.RemoteRequest) (agentcli.RunFunc, error) {
	if err := target.ValidateResume(req.SessionID, req.ResumeScope); err != nil {
		return nil, err
	}
	f.calls++
	f.requests = append(f.requests, req)
	return func(ctx context.Context, emit func(agentcli.Event)) error {
		emit(agentcli.Event{Kind: agentcli.SessionStarted, SessionID: testProviderSession})
		if f.wait {
			<-ctx.Done()
			return agentcli.ErrRemoteStopUnconfirmed
		}
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "Remote fixture"})
		input, cached, output := int64(20), int64(5), int64(3)
		emit(agentcli.Event{Kind: agentcli.Completed, SessionID: testProviderSession, Usage: &tokenusage.Totals{InputTokens: &input, CacheReadInputTokens: &cached, OutputTokens: &output, InputIncludesCache: true}})
		return nil
	}, nil
}

func runtimeRemoteProfile() workspacehost.Profile {
	return workspacehost.Profile{ID: "0123456789abcdef0123456789abcdef", Name: "Test", Kind: workspacehost.SSH, Host: "example.test", User: "test", Port: 22, ProjectPath: "/remote/project"}
}

func TestRemoteSessionBoundResumeAndRestart(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "chat.sqlite")
	store := openStore(t, path)
	registry := &remoteFixtureRegistry{}
	events := make(chan Event, 20)
	service := newService(t, store, registry, func(e Event) { events <- e })
	profile := runtimeRemoteProfile()
	resolve := func(id string) (workspacehost.Target, error) { return workspacehost.NewTarget(profile) }
	service.ConfigureRemote(resolve)
	agent := testAgent(t, store, "black")

	providers, err := service.DiscoverRemoteProviders(profile.ID)
	if err != nil || len(providers) != 1 || !providers[0].Installed || providers[0].AuthStatus != agentcli.AuthNotChecked {
		t.Fatalf("discovery: %+v %v", providers, err)
	}
	session, err := service.CreateRemoteSession(chatstore.SessionInput{AgentID: agent.ID}, profile.ID)
	if err != nil || session.HostID != profile.ID || session.WorkingDir != profile.ProjectPath || session.WorkspaceID != "" {
		t.Fatalf("binding: %+v %v", session, err)
	}
	first, err := service.Send(session.ID, "first")
	if err != nil {
		t.Fatal(err)
	}
	if result := terminalEvent(t, events, first.ID); result.Status != chatstore.StatusCompleted {
		t.Fatalf("first: %+v", result)
	}
	persisted, err := store.GetSession(ctx, session.ID)
	if err != nil || persisted.RemoteResumeBlocked || persisted.ProviderSessionID != testProviderSession {
		t.Fatalf("completion not durable: %+v %v", persisted, err)
	}
	if err := service.Close(); err != nil {
		t.Fatal(err)
	}

	store = openStore(t, path)
	messages, err := store.ListMessages(ctx, session.ID)
	if err != nil || len(messages) != 2 || messages[0].TokenUsage != nil || messages[1].TokenUsage == nil || messages[1].TokenUsage.CacheReadInputTokens == nil || *messages[1].TokenUsage.CacheReadInputTokens != 5 {
		t.Fatalf("remote usage was not persisted: %+v %v", messages, err)
	}
	service = newService(t, store, registry, func(e Event) { events <- e })
	service.ConfigureRemote(resolve)
	profile.ProjectPath = "/changed/path"
	if _, err := service.Send(session.ID, "must reject"); !errors.Is(err, workspacehost.ErrResumeScope) {
		t.Fatalf("profile change accepted: %v", err)
	}
	if registry.calls != 1 {
		t.Fatal("profile mismatch sent provider run")
	}
	profile.ProjectPath = session.WorkingDir
	second, err := service.Send(session.ID, "continue")
	if err != nil {
		t.Fatal(err)
	}
	if result := terminalEvent(t, events, second.ID); result.Status != chatstore.StatusCompleted {
		t.Fatalf("second: %+v", result)
	}
	if registry.requests[1].SessionID != testProviderSession || registry.requests[1].ResumeScope != session.HostScope {
		t.Fatal("resumed wrong provider identity")
	}
	if _, err := service.ForkSession(chatstore.ForkInput{SessionID: session.ID}); !errors.Is(err, chatstore.ErrForkUnavailable) {
		t.Fatalf("remote binding lost on fork: %v", err)
	}
}

func TestRemoteSessionCancelQuarantinesResume(t *testing.T) {
	store := openStore(t, filepath.Join(t.TempDir(), "chat.sqlite"))
	registry := &remoteFixtureRegistry{wait: true}
	events := make(chan Event, 20)
	service := newService(t, store, registry, func(e Event) { events <- e })
	profile := runtimeRemoteProfile()
	service.ConfigureRemote(func(string) (workspacehost.Target, error) { return workspacehost.NewTarget(profile) })
	agent := testAgent(t, store, "black")
	session, err := service.CreateRemoteSession(chatstore.SessionInput{AgentID: agent.ID}, profile.ID)
	if err != nil {
		t.Fatal(err)
	}
	turn, err := service.Send(session.ID, "slow fixture")
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-events:
	case <-time.After(5 * time.Second):
		t.Fatal("fixture not started")
	}
	if err := service.Cancel(session.ID); err != nil {
		t.Fatal(err)
	}
	final := terminalEvent(t, events, turn.ID)
	if final.Status != chatstore.StatusInterrupted || final.Error != agentcli.ErrRemoteStopUnconfirmed.Error() {
		t.Fatalf("unconfirmed cancellation hidden: %+v", final)
	}
	saved, err := store.GetSession(context.Background(), session.ID)
	if err != nil || !saved.RemoteResumeBlocked {
		t.Fatalf("cancel quarantine not durable: %+v %v", saved, err)
	}
	if _, err := service.Send(session.ID, "retry"); !errors.Is(err, chatstore.ErrRemoteResumeBlocked) {
		t.Fatalf("unsafe retry admitted: %v", err)
	}
	if registry.calls != 1 {
		t.Fatal("blocked resume reached provider")
	}
}
