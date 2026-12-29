package agentruntime

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

func TestTeamAdmissionBindsBeforeProviderAndSharesCapacity(t *testing.T) {
	ctx := context.Background()
	store := openStore(t, filepath.Join(t.TempDir(), "db.sqlite3"))
	var ran atomic.Int32
	var bound atomic.Bool
	events := make(chan Event, 128)
	registry := fakeRegistry{run: func(ctx context.Context, req agentcli.Request, emit func(agentcli.Event)) error {
		ran.Add(1)
		if strings.HasSuffix(req.Prompt, "User request:\nteam") && !bound.Load() {
			return errors.New("team launched before binding")
		}
		if req.SessionID != "" {
			return errors.New("new team resumed another session")
		}
		if strings.HasSuffix(req.Prompt, "User request:\nordinary") {
			<-ctx.Done()
			return ctx.Err()
		}
		emit(agentcli.Event{Kind: agentcli.SessionStarted, SessionID: testProviderSession})
		emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "result"})
		return nil
	}}
	service := newService(t, store, registry, func(e Event) { events <- e })
	agent := testAgent(t, service.store, "black")
	root := t.TempDir()
	project, err := service.CreateProject(chatstore.ProjectInput{Name: "Team fixture", RootDir: root})
	if err != nil {
		t.Fatal(err)
	}
	workspaces, err := service.ListWorkspaces(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	var workspace chatstore.Workspace
	if len(workspaces) == 0 {
		workspace, err = service.CreateWorkspace(chatstore.WorkspaceInput{Name: "Team", ProjectID: project.ID, Path: root})
		if err != nil {
			t.Fatal(err)
		}
	} else {
		workspace = workspaces[0]
	}
	input := chatstore.SessionInput{AgentID: agent.ID, WorkspaceID: workspace.ID, Title: "Team"}

	sentinel := errors.New("bind failed")
	_, _, err = service.StartTeamTurn(ctx, input, "team", func(chatstore.Session, chatstore.Turn) error { return sentinel })
	if !errors.Is(err, sentinel) || ran.Load() != 0 {
		t.Fatalf("failed bind launched provider: %v ran %d", err, ran.Load())
	}

	var sessions []chatstore.Session
	for range MaxConcurrentRuns {
		session, err := service.CreateSession(input)
		if err != nil {
			t.Fatal(err)
		}
		sessions = append(sessions, session)
		if _, err := service.Send(session.ID, "ordinary"); err != nil {
			t.Fatal(err)
		}
	}
	_, _, err = service.StartTeamTurn(ctx, input, "team", func(chatstore.Session, chatstore.Turn) error { t.Error("team bound before capacity"); return nil })
	if !errors.Is(err, ErrCapacity) {
		t.Fatalf("team bypassed shared capacity: %v", err)
	}
	for _, session := range sessions {
		_ = service.Cancel(session.ID)
	}

	// Deterministically await completion of ordinary turns before admitting team.
	for range MaxConcurrentRuns {
		for {
			if e := <-events; e.Kind == EventStatus && e.Status != chatstore.StatusRunning {
				break
			}
		}
	}

	session, turn, err := service.StartTeamTurn(ctx, input, "team", func(session chatstore.Session, turn chatstore.Turn) error {
		if session.ID == "" || turn.ID == "" {
			return sentinel
		}
		bound.Store(true)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if event := terminalEvent(t, events, turn.ID); event.Status != chatstore.StatusCompleted {
		t.Fatalf("team turn failed: %+v", event)
	}
	message, err := service.TeamTurn(ctx, session.ID, turn.ID)
	if err != nil || message.Content != "result" || message.Status != chatstore.StatusCompleted {
		t.Fatalf("durable team result: %+v %v", message, err)
	}
	if !session.TeamManaged {
		t.Fatal("team session ownership missing")
	}
	if _, err := service.Send(session.ID, "outside team"); !errors.Is(err, ErrTeamSession) {
		t.Fatalf("ordinary send entered managed session: %v", err)
	}
	if err := service.CancelChat(session.ID); !errors.Is(err, ErrTeamSession) {
		t.Fatalf("ordinary stop entered managed session: %v", err)
	}
	if session.Personal || session.WorkspaceID != workspace.ID {
		t.Fatal("team escaped selected project")
	}
}
