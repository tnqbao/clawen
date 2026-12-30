package chatstore

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	"gauas.local/clawen/internal/teamdomain"
)

func routedFixture(t *testing.T) (teamFixture, teamdomain.CreateRun) {
	t.Helper()
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "team.sqlite"))
	members := []*Agent{&f.lead, &f.first, &f.second}
	roles := []string{"lead", "code", "design"}
	ids := make([]string, 0, len(members))
	for i, agent := range members {
		agent.Role, agent.SkillIDs = roles[i], nil
		updated, err := f.store.UpdateAgent(ctx, agent.ID, agent.AgentInput)
		must(t, err)
		*agent = updated
		ids = append(ids, agent.ID)
	}
	_, err := f.store.SetProjectAgents(ctx, f.workspace.ProjectID, ids)
	must(t, err)
	source, err := f.store.CreateSession(ctx, SessionInput{AgentID: f.lead.ID, WorkspaceID: f.workspace.ID, Provider: "codex"})
	must(t, err)
	proposal := teamdomain.CreateRun{LeadAgentID: f.lead.ID, WorkspaceID: f.workspace.ID, Goal: "Review", ProjectRouted: true, SourceSessionID: source.ID, Tasks: []teamdomain.TaskSpec{
		{ID: "code", WorkerAgentID: f.first.ID, Goal: "Inspect code", Deliverable: "Review", WorkerRole: "code", RequiredSkillIDs: []string{"coding"}, AssignmentReason: "Engineering"},
		{ID: "design", WorkerAgentID: f.second.ID, Goal: "Inspect design", Deliverable: "Review", WorkerRole: "design", RequiredSkillIDs: []string{"ui-design"}, AssignmentReason: "Design"},
	}}
	return f, proposal
}

func TestProjectRosterAndSkillsRevalidated(t *testing.T) {
	ctx := context.Background()
	f, input := routedFixture(t)
	snap, err := f.store.CreateTeamRun(ctx, input)
	must(t, err)
	if snap.Run.SourceSessionID != input.SourceSessionID || !snap.Run.ProjectRouted || snap.Tasks[0].WorkerRole != "code" {
		t.Fatal(snap)
	}
	bad := input
	bad.Tasks = append([]teamdomain.TaskSpec(nil), input.Tasks...)
	bad.Tasks[0].RequiredSkillIDs = []string{"ui-design"}
	_, err = f.store.CreateTeamRun(ctx, bad)
	wantError(t, err, ErrInvalid)
	bad.Tasks[0] = input.Tasks[0]
	bad.Tasks[0].WorkerAgentID = f.second.ID
	_, err = f.store.CreateTeamRun(ctx, bad)
	wantError(t, err, ErrInvalid)
	f.first.SkillIDs = []string{"debugging"}
	_, err = f.store.UpdateAgent(ctx, f.first.ID, f.first.AgentInput)
	must(t, err)
	_, err = f.store.DecideTeamRun(ctx, teamdomain.RunDecision{RunID: snap.Run.ID, Revision: snap.Run.Revision, Approve: true, Key: "stale"})
	wantError(t, err, ErrInvalid)
	f.first.SkillIDs = []string{"coding"}
	_, err = f.store.UpdateAgent(ctx, f.first.ID, f.first.AgentInput)
	must(t, err)
	snap = approveTeam(t, f.store, snap, "approved")
	// Removing B after approval invalidates dispatch for B, but not A.
	_, err = f.store.SetProjectAgents(ctx, f.workspace.ProjectID, []string{f.lead.ID, f.first.ID})
	must(t, err)
	_, err = f.store.StartTeamAttempt(ctx, teamdomain.StartAttempt{TaskID: snap.Tasks[1].ID, Provider: "claude", Key: "removed"})
	wantError(t, err, ErrInvalid)
	attempt := startAttempt(t, f.store, snap.Tasks[0].ID, "codex", "still-member")
	f.first.SkillIDs = []string{"testing"}
	_, err = f.store.UpdateAgent(ctx, f.first.ID, f.first.AgentInput)
	must(t, err)
	turn := reserveTeamTurn(t, f.store, f.workspace, f.first)
	_, err = f.store.BindTeamAttempt(ctx, teamdomain.BindAttempt{AttemptID: attempt.ID, SessionID: turn.SessionID, TurnID: turn.ID, Key: "stale-bind"})
	wantError(t, err, ErrInvalid)
}

func TestProjectPlanMigrationV8PreservesManualRuns(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "v8.sqlite")
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	tx, err := db.BeginTx(ctx, nil)
	must(t, err)
	for i, migration := range [][]string{migrationV1, migrationV2, migrationV3, migrationV4, migrationV5, migrationV6, migrationV7, migrationV8} {
		must(t, applyMigration(ctx, tx, i+1, migration))
	}
	must(t, tx.Commit())
	s := &Store{db: db}
	project, err := s.CreateProject(ctx, ProjectInput{Name: "Old project", RootDir: t.TempDir()})
	must(t, err)
	workspaces, err := s.ListWorkspaces(ctx, project.ID)
	must(t, err)
	lead, err := s.CreateAgent(ctx, AgentInput{Name: "Lead", Avatar: "black", Provider: "codex"})
	must(t, err)
	worker, err := s.CreateAgent(ctx, AgentInput{Name: "Worker", Avatar: "orange", Provider: "claude"})
	must(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO team_runs(id,lead_agent_id,workspace_id,goal,status,revision,created_at,updated_at) VALUES('old-run',?,?, 'Old manual plan','proposed',1,1,1)`, lead.ID, workspaces[0].ID)
	must(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO team_tasks(id,run_id,worker_agent_id,goal,deliverable,position,status,created_at,updated_at) VALUES('old-task','old-run',?,'Inspect','Review',0,'proposed',1,1)`, worker.ID)
	must(t, err)
	must(t, s.Close())
	upgraded := openTestStore(t, path)
	snap, err := upgraded.TeamSnapshot(ctx, "old-run")
	must(t, err)
	if snap.Run.ProjectRouted || snap.Run.SourceSessionID != "" || snap.Run.Goal != "Old manual plan" || len(snap.Tasks) != 1 || len(snap.Tasks[0].RequiredSkillIDs) != 0 || snap.Tasks[0].WorkerRole != "" {
		t.Fatal(snap)
	}
}
