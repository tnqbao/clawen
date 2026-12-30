package teamruntime

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

type fixtureRegistry struct {
	plan         string
	planChunks   []string
	planGate     chan struct{}
	reportGate   chan struct{}
	failWorkers  bool
	starts       chan agentcli.Request
	controls     map[agentcli.ProviderID]chan struct{}
	continuation atomic.Uint64
}

func (f *fixtureRegistry) Providers() []agentcli.Provider {
	return []agentcli.Provider{{ID: "codex", Name: "Codex", Enabled: true, Installed: true}, {ID: "claude", Name: "Claude", Enabled: true, Installed: true}}
}
func (f *fixtureRegistry) Prepare(request agentcli.Request) (agentcli.RunFunc, error) {
	return func(ctx context.Context, emit func(agentcli.Event)) error {
		f.starts <- request
		if request.SessionID != "" {
			return fmt.Errorf("fresh team turn resumed")
		}
		emit(agentcli.Event{Kind: agentcli.SessionStarted, SessionID: fmt.Sprintf("a868bc53-6cfe-4c4a-9222-%012x", f.continuation.Add(1))})

		switch {
		case strings.Contains(request.Prompt, "Propose a bounded plan"):
			if len(f.planChunks) == 0 {
				emit(agentcli.Event{Kind: agentcli.TextDelta, Text: f.plan})
				break
			}
			for i, chunk := range f.planChunks {
				if i != 0 {
					select {
					case <-ctx.Done():
						return ctx.Err()
					case <-f.planGate:
					}
				}
				emit(agentcli.Event{Kind: agentcli.TextDelta, Text: chunk})
			}
		case strings.Contains(request.Prompt, "Synthesize the actual outcomes"):
			if f.reportGate == nil {
				emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "actual report"})
				break
			}
			emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "actual "})
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-f.reportGate:
			}
			emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "report"})
		default:
			// Test controls the real run lifecycle; no timers simulate success.
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-f.controls[request.Provider]:
				if f.failWorkers {
					return fmt.Errorf("fixture worker failed")
				}
				emit(agentcli.Event{Kind: agentcli.TextDelta, Text: "actual result"})
			}
		}
		return nil
	}, nil
}

type fixture struct {
	store    *chatstore.Store
	runtime  *agentruntime.Service
	team     *Service
	registry *fixtureRegistry
	input    PlanRequestInput
}

func setup(t *testing.T) fixture {
	t.Helper()
	ctx := context.Background()
	store, err := chatstore.Open(ctx, filepath.Join(t.TempDir(), "fixture.sqlite3"))
	if err != nil {
		t.Fatal(err)
	}
	lead, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "Lead", Avatar: "black", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	a, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "A", Avatar: "orange", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	b, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "B", Avatar: "cat4", Provider: "claude"})
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	project, err := store.CreateProject(ctx, chatstore.ProjectInput{Name: "Project", RootDir: root})
	if err != nil {
		t.Fatal(err)
	}
	workspaces, err := store.ListWorkspaces(ctx, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	var workspace chatstore.Workspace
	if len(workspaces) == 0 {
		workspace, err = store.CreateWorkspace(ctx, chatstore.WorkspaceInput{Name: "Project", ProjectID: project.ID, Path: root})
		if err != nil {
			t.Fatal(err)
		}
	} else {
		workspace = workspaces[0]
	}
	plan, _ := json.Marshal(planDocument{Version: 1, Tasks: []planTaskV1{
		{ID: "a", WorkerAgentID: a.ID, Goal: "inspect", Deliverable: "findings"},
		{ID: "b", WorkerAgentID: b.ID, Goal: "review", Deliverable: "summary"},
		{ID: "c", WorkerAgentID: a.ID, Goal: "followup", Deliverable: "result", Dependencies: []string{"b"}},
	}})
	registry := &fixtureRegistry{plan: string(plan), starts: make(chan agentcli.Request, 32), controls: map[agentcli.ProviderID]chan struct{}{"codex": make(chan struct{}, 4), "claude": make(chan struct{}, 4)}}
	runtime, err := agentruntime.New(store, registry, nil)
	if err != nil {
		t.Fatal(err)
	}
	team, err := New(store, runtime, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { team.Close(); _ = runtime.Close() })
	return fixture{store: store, runtime: runtime, team: team, registry: registry, input: PlanRequestInput{LeadAgentID: lead.ID, WorkspaceID: workspace.ID, WorkerAgentIDs: []string{a.ID, b.ID}, Goal: "Plan a team review"}}
}

func awaitStart(t *testing.T, starts <-chan agentcli.Request) agentcli.Request {
	t.Helper()
	select {
	case request := <-starts:
		return request
	case <-time.After(5 * time.Second):
		t.Fatal("provider did not start")
	}
	return agentcli.Request{}
}

func await(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("condition did not become true")
}

func collect(t *testing.T, f fixture) teamdomain.Snapshot {
	t.Helper()
	ctx := context.Background()
	request, err := f.team.RequestPlan(ctx, f.input)
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)

	var result ProposalResult
	await(t, func() bool {
		result, err = f.team.CollectPlan(ctx, request.ID)
		if err != nil {
			t.Fatal(err)
		}
		if result.Request.Status == teamdomain.Failed {
			t.Fatalf("plan failed: %s", result.Request.Error)
		}
		return result.Snapshot != nil
	})
	again, err := f.team.CollectPlan(ctx, request.ID)
	if err != nil || again.Snapshot == nil || again.Snapshot.Run.ID != result.Snapshot.Run.ID {
		t.Fatalf("duplicate plan collection: %+v %v", again, err)
	}
	select {
	case <-f.registry.starts:
		t.Fatal("worker launched before approval")
	default:
	}
	return *result.Snapshot
}

func TestApprovedTeamMixedProvidersCancellationRetryAndReport(t *testing.T) {
	ctx := context.Background()
	f := setup(t)
	snapshot := collect(t, f)
	approved, err := f.team.Decide(ctx, teamdomain.RunDecision{RunID: snapshot.Run.ID, Revision: snapshot.Run.Revision, Approve: true, Key: "approve"})
	if err != nil {
		t.Fatal(err)
	}
	first := awaitStart(t, f.registry.starts)
	second := awaitStart(t, f.registry.starts)
	if first.Provider == second.Provider {
		t.Fatalf("mixed providers lost: %s %s", first.Provider, second.Provider)
	}
	select {
	case <-f.registry.starts:
		t.Fatal("third concurrent worker")
	default:
	}
	// Cancel worker B; dependent C must become blocked. A may finish normally.
	taskB := approved.Tasks[1].ID
	_, err = f.team.CancelTask(ctx, teamdomain.TaskCommand{TaskID: taskB, Key: "stop-b"})
	if err != nil {
		t.Fatal(err)
	}
	f.registry.controls["codex"] <- struct{}{}
	var state teamdomain.Snapshot
	await(t, func() bool {
		state, err = f.team.Snapshot(ctx, snapshot.Run.ID)
		if err != nil {
			t.Fatal(err)
		}
		return state.Tasks[0].Status == teamdomain.Completed && state.Tasks[1].Status == teamdomain.Cancelled && state.Tasks[2].Status == teamdomain.Blocked
	})
	_, err = f.team.RetryTask(ctx, teamdomain.TaskCommand{TaskID: taskB, Key: "retry-b"})
	if err != nil {
		t.Fatal(err)
	}
	request := awaitStart(t, f.registry.starts)
	if request.Provider != "claude" {
		t.Fatalf("wrong retry provider %s", request.Provider)
	}
	// Delayed replay of A's previous cancellation key must not cancel new B.
	_, err = f.team.CancelTask(ctx, teamdomain.TaskCommand{TaskID: taskB, Key: "stop-b"})
	if err != nil {
		t.Fatal(err)
	}
	f.registry.controls["claude"] <- struct{}{}
	request = awaitStart(t, f.registry.starts)
	if request.Provider != "codex" || !strings.Contains(request.Prompt, "actual result") {
		t.Fatalf("dependent result missing: %+v", request)
	}
	f.registry.controls["codex"] <- struct{}{}
	await(t, func() bool {
		state, err = f.team.Snapshot(ctx, snapshot.Run.ID)
		if err != nil {
			t.Fatal(err)
		}
		return state.Run.Status == teamdomain.Completed
	})

	if len(state.Attempts) != 4 {
		t.Fatalf("expected 4 attempts, got %d", len(state.Attempts))
	}
	seen := map[string]bool{snapshot.Run.LeadSessionID: true}
	for _, attempt := range state.Attempts {
		if attempt.SessionID == "" || attempt.TurnID == "" || seen[attempt.SessionID] {
			t.Fatalf("shared or missing local session: %+v", attempt)
		}
		seen[attempt.SessionID] = true
	}
	select {
	case <-f.registry.starts:
		t.Fatal("hidden automatic report launch")
	default:
	}
	report, err := f.team.RequestReport(ctx, teamdomain.RunCommand{RunID: snapshot.Run.ID, Key: "report"})
	if err != nil || report.Run.ReportSessionID == "" || seen[report.Run.ReportSessionID] {
		t.Fatalf("report binding: %+v %v", report.Run, err)
	}
	request = awaitStart(t, f.registry.starts)
	if !strings.Contains(request.Prompt, "actual result") {
		t.Fatal("report missing actual result")
	}
	await(t, func() bool {
		message, err := f.runtime.TeamTurn(ctx, report.Run.ReportSessionID, report.Run.ReportTurnID)
		return err == nil && message.Status == chatstore.StatusCompleted && message.Content == "actual report"
	})
	_, err = f.team.RequestReport(ctx, teamdomain.RunCommand{RunID: snapshot.Run.ID, Key: "report-replay"})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-f.registry.starts:
		t.Fatal("duplicate report launched")
	default:
	}
}

func TestRestartDoesNotReplayApprovedQueue(t *testing.T) {
	ctx := context.Background()
	f := setup(t)
	proposal := collect(t, f)
	f.team.Close()
	// Persist approval while no dispatcher exists, as if the previous process
	// exited immediately after the transaction.
	decision := teamdomain.RunDecision{RunID: proposal.Run.ID, Revision: proposal.Run.Revision, Approve: true, Key: "approve"}
	if _, err := f.store.DecideTeamRun(ctx, decision); err != nil {
		t.Fatal(err)
	}
	restarted, err := New(f.store, f.runtime, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Close()
	// Exact retry of the old approval operation must not reactivate a queue.
	if _, err := restarted.Decide(ctx, decision); err != nil {
		t.Fatal(err)
	}
	select {
	case <-f.registry.starts:
		t.Fatal("automatic replay after restart")
	case <-time.After(2 * pollInterval):
	}
	if _, err := restarted.ResumeRun(ctx, proposal.Run.ID); err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
}

func TestInvalidLeadOutputNeverCreatesExecutableProposal(t *testing.T) {
	f := setup(t)
	f.registry.plan = "ordinary prose with commands and no structured plan"
	ctx := context.Background()
	request, err := f.team.RequestPlan(ctx, f.input)
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	await(t, func() bool {
		result, err := f.team.CollectPlan(ctx, request.ID)
		if err != nil {
			t.Fatal(err)
		}
		if result.Snapshot != nil {
			t.Fatal("invalid lead output persisted as executable plan")
		}
		return result.Request.Status == teamdomain.Failed
	})
	runs, err := f.team.ListRuns(ctx, "")
	if err != nil || len(runs) != 0 {
		t.Fatalf("unexpected runs %v %v", runs, err)
	}
}

func TestWaitingApprovalOccupiesWorkerUntilResolved(t *testing.T) {
	ctx := context.Background()
	f := setup(t)
	proposal := collect(t, f)
	approved, err := f.store.DecideTeamRun(ctx, teamdomain.RunDecision{RunID: proposal.Run.ID, Revision: proposal.Run.Revision, Approve: true, Key: "approve"})
	if err != nil {
		t.Fatal(err)
	}

	var attempt teamdomain.Attempt
	session, turn, err := f.runtime.StartTeamTurn(ctx, chatstore.SessionInput{AgentID: approved.Tasks[0].WorkerAgentID, WorkspaceID: approved.Run.WorkspaceID}, "manual fixture", func(session chatstore.Session, turn chatstore.Turn) error {
		var err error
		attempt, err = f.store.StartTeamAttempt(ctx, teamdomain.StartAttempt{TaskID: approved.Tasks[0].ID, Provider: session.Provider, Key: "start-waiting"})
		if err != nil {
			return err
		}
		attempt, err = f.store.BindTeamAttempt(ctx, teamdomain.BindAttempt{AttemptID: attempt.ID, SessionID: session.ID, TurnID: turn.ID, Key: "bind-waiting"})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = awaitStart(t, f.registry.starts)
	f.registry.controls["codex"] <- struct{}{}
	await(t, func() bool {
		msg, err := f.runtime.TeamTurn(ctx, session.ID, turn.ID)
		return err == nil && msg.Status == chatstore.StatusCompleted
	})
	_, err = f.store.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: attempt.ID, Status: teamdomain.WaitingApproval, Result: "reviewed output", Key: "waiting"})
	if err != nil {
		t.Fatal(err)
	}

	restarted := f.team
	if _, err := restarted.ResumeRun(ctx, approved.Run.ID); err != nil {
		t.Fatal(err)
	}
	if request := awaitStart(t, f.registry.starts); request.Provider != "claude" {
		t.Fatalf("wrong free worker: %s", request.Provider)
	}
	f.registry.controls["claude"] <- struct{}{}
	await(t, func() bool {
		current, err := restarted.Snapshot(ctx, approved.Run.ID)
		return err == nil && current.Tasks[1].Status == teamdomain.Completed
	})
	select {
	case <-f.registry.starts:
		t.Fatal("waiting-approval worker launched duplicate")
	case <-time.After(2 * pollInterval):
	}
	state, err := restarted.Snapshot(ctx, approved.Run.ID)
	if err != nil || state.Tasks[2].Status != teamdomain.Queued {
		t.Fatalf("waiting worker falsely failed queued task: %+v %v", state.Tasks, err)
	}
	if _, err := restarted.CancelTask(ctx, teamdomain.TaskCommand{TaskID: approved.Tasks[0].ID, Key: "resolve-waiting"}); err != nil {
		t.Fatal(err)
	}
	if request := awaitStart(t, f.registry.starts); request.Provider != "codex" {
		t.Fatalf("worker not released")
	}
}
