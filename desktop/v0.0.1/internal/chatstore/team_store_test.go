package chatstore

import (
	"context"
	"path/filepath"
	"reflect"
	"testing"

	"gauas.local/clawen/internal/teamdomain"
)

type teamFixture struct {
	store               *Store
	workspace           Workspace
	lead, first, second Agent
}

func makeTeamFixture(t *testing.T, path string) teamFixture {
	t.Helper()
	ctx := context.Background()
	s := openTestStore(t, path)
	project, err := s.CreateProject(ctx, ProjectInput{Name: "Project", RootDir: t.TempDir()})
	must(t, err)
	workspaces, err := s.ListWorkspaces(ctx, project.ID)
	must(t, err)
	if len(workspaces) != 1 {
		t.Fatal(workspaces)
	}
	lead, err := s.CreateAgent(ctx, AgentInput{Name: "Lead", Avatar: "black", Provider: "codex"})
	must(t, err)
	first, err := s.CreateAgent(ctx, AgentInput{Name: "First", Avatar: "orange", Provider: "codex"})
	must(t, err)
	second, err := s.CreateAgent(ctx, AgentInput{Name: "Second", Avatar: "calico", Provider: "claude"})
	must(t, err)
	return teamFixture{s, workspaces[0], lead, first, second}
}

func (f teamFixture) plan() teamdomain.CreateRun {
	return teamdomain.CreateRun{LeadAgentID: f.lead.ID, WorkspaceID: f.workspace.ID, Goal: "Review project", Tasks: []teamdomain.TaskSpec{
		{ID: "a", WorkerAgentID: f.first.ID, Goal: "Inspect", Deliverable: "Report"},
		{ID: "b", WorkerAgentID: f.second.ID, Goal: "Review", Deliverable: "Report", Dependencies: []string{"a"}},
		{ID: "c", WorkerAgentID: f.first.ID, Goal: "Summarize", Deliverable: "Report", Dependencies: []string{"b"}},
	}}
}
func (f teamFixture) propose(t *testing.T) teamdomain.Snapshot {
	t.Helper()
	snap, err := f.store.CreateTeamRun(context.Background(), f.plan())
	must(t, err)
	return snap
}
func approveTeam(t *testing.T, s *Store, snap teamdomain.Snapshot, key string) teamdomain.Snapshot {
	t.Helper()
	result, err := s.DecideTeamRun(context.Background(), teamdomain.RunDecision{RunID: snap.Run.ID, Revision: snap.Run.Revision, Approve: true, Key: key})
	must(t, err)
	return result
}
func startAttempt(t *testing.T, s *Store, taskID, provider, key string) teamdomain.Attempt {
	t.Helper()
	attempt, err := s.StartTeamAttempt(context.Background(), teamdomain.StartAttempt{TaskID: taskID, Provider: provider, Key: key})
	must(t, err)
	return attempt
}
func reserveTeamTurn(t *testing.T, s *Store, workspace Workspace, agent Agent) Turn {
	t.Helper()
	ctx := context.Background()
	session, err := s.CreateTeamSession(ctx, SessionInput{AgentID: agent.ID, WorkspaceID: workspace.ID, WorkingDir: workspace.Path, Provider: agent.Provider})
	must(t, err)
	return startTestTurn(t, s, session.ID, "test prompt")
}
func completeTeamProvider(t *testing.T, f teamFixture, attempt teamdomain.Attempt, agent Agent, key string) {
	t.Helper()
	ctx := context.Background()
	turn := reserveTeamTurn(t, f.store, f.workspace, agent)
	_, err := f.store.BindTeamAttempt(ctx, teamdomain.BindAttempt{AttemptID: attempt.ID, SessionID: turn.SessionID, TurnID: turn.ID, Key: key})
	must(t, err)
	_, err = f.store.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: attempt.ID, Status: teamdomain.Completed, Key: key + "-premature"})
	wantError(t, err, ErrConflict)
	must(t, f.store.AppendAssistant(ctx, turn.ID, "actual provider result"))
	must(t, f.store.FinishTurn(ctx, turn.ID, StatusCompleted, ""))
}

func TestTeamSessionIsolation(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "history.sqlite"))
	input := SessionInput{AgentID: f.first.ID, Provider: "claude", WorkspaceID: f.workspace.ID}
	_, err := f.store.CreateTeamSession(ctx, input)
	wantError(t, err, ErrInvalid)
	input.Provider = "codex"
	ordinary, err := f.store.CreateSession(ctx, input)
	must(t, err)
	team, err := f.store.CreateTeamSession(ctx, input)
	must(t, err)
	if ordinary.TeamManaged || !team.TeamManaged || ordinary.ID == team.ID {
		t.Fatal(ordinary, team)
	}
	stored, err := f.store.GetSession(ctx, team.ID)
	must(t, err)
	if !stored.TeamManaged {
		t.Fatal("team flag was not durable")
	}
	snap := approveTeam(t, f.store, f.propose(t), "isolated-approve")
	attempt := startAttempt(t, f.store, snap.Tasks[0].ID, "codex", "isolated-start")
	ordinaryTurn := startTestTurn(t, f.store, ordinary.ID, "ordinary")
	_, err = f.store.BindTeamAttempt(ctx, teamdomain.BindAttempt{AttemptID: attempt.ID, SessionID: ordinary.ID, TurnID: ordinaryTurn.ID, Key: "ordinary-bind"})
	wantError(t, err, ErrInvalid)
}

func TestTeamPlanValidationAndLeadReplay(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "history.sqlite"))
	for _, modify := range []func(*teamdomain.CreateRun){
		func(p *teamdomain.CreateRun) { p.Tasks[0].Dependencies = []string{"c"} },
		func(p *teamdomain.CreateRun) { p.Tasks[0].Dependencies = []string{"unknown"} },
		func(p *teamdomain.CreateRun) { p.Tasks[2].Dependencies = []string{"a", "a"} },
		func(p *teamdomain.CreateRun) { p.Tasks[0].WorkerAgentID = f.lead.ID },
		func(p *teamdomain.CreateRun) { p.Tasks[0].WorkerAgentID = "unknown" },
		func(p *teamdomain.CreateRun) { p.Tasks[1].ID = p.Tasks[0].ID },
	} {
		plan := f.plan()
		modify(&plan)
		_, err := f.store.CreateTeamRun(ctx, plan)
		wantError(t, err, ErrInvalid)
	}
	leadTurn := reserveTeamTurn(t, f.store, f.workspace, f.lead)
	must(t, f.store.FinishTurn(ctx, leadTurn.ID, StatusCompleted, ""))
	plan := f.plan()
	plan.LeadSessionID = leadTurn.SessionID
	one, err := f.store.CreateTeamRun(ctx, plan)
	must(t, err)
	two, err := f.store.CreateTeamRun(ctx, plan)
	must(t, err)
	if one.Run.ID != two.Run.ID || one.LastSequence != two.LastSequence {
		t.Fatal("duplicate lead proposal")
	}
	plan.Tasks[1].Goal = "Changed goal"
	_, err = f.store.CreateTeamRun(ctx, plan)
	wantError(t, err, ErrConflict)
	runs, err := f.store.ListTeamRuns(ctx, "")
	must(t, err)
	if len(runs) != 1 {
		t.Fatal(runs)
	}
}

func TestTeamLifecycle(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "history.sqlite"))
	s := f.store
	proposal := f.propose(t)
	a, b, c := proposal.Tasks[0], proposal.Tasks[1], proposal.Tasks[2]
	if proposal.Run.Status != teamdomain.Proposed || !reflect.DeepEqual(b.Dependencies, []string{a.ID}) || !reflect.DeepEqual(c.Dependencies, []string{b.ID}) {
		t.Fatal(proposal)
	}
	wantError(t, s.DeleteAgent(ctx, f.first.ID), ErrAssociated)
	wantError(t, s.DeleteAgent(ctx, f.lead.ID), ErrAssociated)
	wantError(t, s.DeleteWorkspace(ctx, f.workspace.ID), ErrAssociated)
	_, err := s.UpdateWorkspace(ctx, f.workspace.ID, WorkspaceInput{Name: "Moved", ProjectID: f.workspace.ProjectID, Path: t.TempDir()})
	wantError(t, err, ErrAssociated)
	_, err = s.StartTeamAttempt(ctx, teamdomain.StartAttempt{TaskID: a.ID, Provider: "codex", Key: "before-approve"})
	wantError(t, err, ErrConflict)
	_, err = s.DecideTeamRun(ctx, teamdomain.RunDecision{RunID: proposal.Run.ID, Revision: 2, Approve: true, Key: "bad-rev"})
	wantError(t, err, ErrConflict)
	snap := approveTeam(t, s, proposal, "approve")
	replay := approveTeam(t, s, proposal, "approve")
	exists, err := s.TeamCommandExists(ctx, "approve")
	must(t, err)
	if !exists {
		t.Fatal("approved command not discoverable")
	}
	exists, err = s.TeamCommandExists(ctx, "unseen")
	must(t, err)
	if exists {
		t.Fatal("unseen command present")
	}
	if snap.LastSequence != replay.LastSequence {
		t.Fatal("approval replay added events")
	}
	_, err = s.StartTeamAttempt(ctx, teamdomain.StartAttempt{TaskID: b.ID, Provider: "claude", Key: "blocked"})
	wantError(t, err, ErrConflict)
	first := startAttempt(t, s, a.ID, "codex", "first")
	duplicate := startAttempt(t, s, a.ID, "codex", "first")
	if first.ID != duplicate.ID {
		t.Fatal("duplicate start")
	}
	_, err = s.StartTeamAttempt(ctx, teamdomain.StartAttempt{TaskID: a.ID, Provider: "codex", Key: "duplicate"})
	wantError(t, err, ErrConflict)
	wrongTurn := reserveTeamTurn(t, s, f.workspace, f.second)
	_, err = s.BindTeamAttempt(ctx, teamdomain.BindAttempt{AttemptID: first.ID, SessionID: wrongTurn.SessionID, TurnID: wrongTurn.ID, Key: "wrong-agent"})
	wantError(t, err, ErrInvalid)
	must(t, s.FinishTurn(ctx, wrongTurn.ID, StatusCancelled, ""))
	completeTeamProvider(t, f, first, f.first, "bind-first")
	finish := teamdomain.FinishAttempt{AttemptID: first.ID, Status: teamdomain.Completed, Result: "actual provider result", Key: "finish-first"}
	_, err = s.FinishTeamAttempt(ctx, finish)
	must(t, err)
	finishedSnapshot, err := s.TeamSnapshot(ctx, proposal.Run.ID)
	must(t, err)
	_, err = s.FinishTeamAttempt(ctx, finish)
	must(t, err)
	afterReplay, err := s.TeamSnapshot(ctx, proposal.Run.ID)
	must(t, err)
	if afterReplay.LastSequence != finishedSnapshot.LastSequence {
		t.Fatal("finish replay added event")
	}
	fail := startAttempt(t, s, b.ID, "claude", "start-b")
	_, err = s.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: fail.ID, Status: teamdomain.Failed, Error: "Provider unavailable", Key: "fail-b"})
	must(t, err)
	snap, err = s.TeamSnapshot(ctx, proposal.Run.ID)
	must(t, err)
	if snap.Tasks[2].Status != teamdomain.Blocked || snap.Run.Status != teamdomain.Failed {
		t.Fatal(snap)
	}
	snap, err = s.RetryTeamTask(ctx, teamdomain.TaskCommand{TaskID: b.ID, Key: "retry-b"})
	must(t, err)
	if snap.Tasks[1].Status != teamdomain.Queued || snap.Tasks[2].Status != teamdomain.Queued {
		t.Fatal(snap)
	}
	retry := startAttempt(t, s, b.ID, "claude", "start-b-again")
	if retry.Number != 2 || retry.ID == fail.ID {
		t.Fatal(retry)
	}
	_, err = s.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: fail.ID, Status: teamdomain.Completed, Key: "late-b"})
	wantError(t, err, ErrConflict)
	completeTeamProvider(t, f, retry, f.second, "bind-b-again")
	_, err = s.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: retry.ID, Status: teamdomain.Completed, Result: "reviewed", Key: "finish-b"})
	must(t, err)
	last := startAttempt(t, s, c.ID, "codex", "start-c")
	completeTeamProvider(t, f, last, f.first, "bind-c")
	_, err = s.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: last.ID, Status: teamdomain.Completed, Result: "summary", Key: "finish-c"})
	must(t, err)
	snap, err = s.TeamSnapshot(ctx, proposal.Run.ID)
	must(t, err)
	if snap.Run.Status != teamdomain.Completed || len(snap.Attempts) != 4 {
		t.Fatal(snap)
	}
	report := reserveTeamTurn(t, s, f.workspace, f.lead)
	snap, err = s.BindTeamReport(ctx, teamdomain.BindReport{RunID: snap.Run.ID, SessionID: report.SessionID, TurnID: report.ID, Key: "report"})
	must(t, err)
	if snap.Run.ReportSessionID != report.SessionID || snap.Run.ReportTurnID != report.ID {
		t.Fatal(snap.Run)
	}
	_, err = s.BindTeamReport(ctx, teamdomain.BindReport{RunID: snap.Run.ID, SessionID: report.SessionID, TurnID: report.ID, Key: "second-report"})
	wantError(t, err, ErrConflict)
	events, err := s.TeamEvents(ctx, snap.Run.ID, 0)
	must(t, err)
	keys := map[string]bool{}
	var sequence int64
	for _, e := range events {
		if e.Sequence <= sequence || keys[e.IdempotencyKey] {
			t.Fatal("non-monotonic or duplicate event")
		}
		sequence = e.Sequence
		keys[e.IdempotencyKey] = true
	}
	if sequence != snap.LastSequence {
		t.Fatal("bad snapshot cursor")
	}
	suffix, err := s.TeamEvents(ctx, snap.Run.ID, events[len(events)-2].Sequence)
	must(t, err)
	if len(suffix) != 1 || suffix[0].Sequence != sequence {
		t.Fatal(suffix)
	}
}
