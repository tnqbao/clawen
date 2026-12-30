package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
	"gauas.local/clawen/internal/teamruntime"
)

// This exercises the actual Wails Runtime binding methods, SQLite and the
// installed-CLI adapter path against two isolated shell protocol fixtures.
// It never discovers or invokes a real provider executable.
func TestTeamWailsBindingsWithLocalCLI(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux local subprocess fixture")
	}
	ctx := context.Background()
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	workspacePath := filepath.Join(dir, "workspace")
	for _, path := range []string{bin, workspacePath} {
		if err := os.Mkdir(path, 0700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin)
	store, err := chatstore.Open(ctx, filepath.Join(dir, "fixture.sqlite3"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	createAgent := func(name, avatar, provider string) chatstore.Agent {
		agent, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: name, Avatar: avatar, Provider: provider})
		if err != nil {
			t.Fatal(err)
		}
		return agent
	}
	lead := createAgent("Lead", "black", "codex")
	a := createAgent("Worker A", "orange", "codex")
	b := createAgent("Worker B", "cat4", "claude")
	project, err := store.CreateProject(ctx, chatstore.ProjectInput{Name: "Fixture", RootDir: workspacePath})
	if err != nil {
		t.Fatal(err)
	}
	workspaces, err := store.ListWorkspaces(ctx, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	var workspace chatstore.Workspace
	if len(workspaces) == 0 {
		workspace, err = store.CreateWorkspace(ctx, chatstore.WorkspaceInput{Name: "Fixture", ProjectID: project.ID, Path: workspacePath})
		if err != nil {
			t.Fatal(err)
		}
	} else {
		workspace = workspaces[0]
	}
	plan, err := json.Marshal(map[string]any{"version": 1, "tasks": []teamdomain.TaskSpec{
		{ID: "read", WorkerAgentID: a.ID, Goal: "Read test", Deliverable: "Findings"},
		{ID: "review", WorkerAgentID: b.ID, Goal: "Review test", Deliverable: "Summary"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	planItem, err := json.Marshal(map[string]any{"type": "item.completed", "item": map[string]string{"id": "p", "type": "agent_message", "text": string(plan)}})
	if err != nil {
		t.Fatal(err)
	}

	// All fixture script inputs are test-generated; no user or provider
	// content is interpolated into executable code.
	codex := `#!/bin/sh
set -eu
test -f .team-fixture
case "$*" in *"--sandbox read-only"*"--ask-for-approval never"*"--json"*) ;; *) exit 91 ;; esac
case "$*" in *"resume"*) exit 92 ;; esac
prompt=$(/bin/cat)
continuation=$(/bin/cat /proc/sys/kernel/random/uuid)
printf '{"type":"thread.started","thread_id":"%s"}\n' "$continuation"
case "$prompt" in
*"Propose a bounded plan"*)
  printf '%s\n' '` + string(planItem) + `' ;;
*"Execute only this approved task"*)
  printf '%s\n' '{"type":"item.completed","item":{"id":"a","type":"agent_message","text":"fixture Codex worker"}}' ;;
*"Synthesize the actual outcomes"*)
  printf '%s\n' '{"type":"item.completed","item":{"id":"r","type":"agent_message","text":"fixture lead report"}}' ;;
*) exit 93 ;;
esac
printf '%s\n' '{"type":"turn.completed"}'
`
	claude := `#!/bin/sh
set -eu
test -f .team-fixture
case "$*" in *"--restricted"*"--permission-mode plan"*"--tools Read,Grep,Glob"*"--disallowedTools mcp__*"*) ;; *) exit 91 ;; esac
case "$*" in *"--resume"*) exit 92 ;; esac
prompt=$(/bin/cat)
case "$prompt" in *"Execute only this approved task"*) ;; *) exit 93 ;; esac
continuation=$(/bin/cat /proc/sys/kernel/random/uuid)
printf '{"type":"result","subtype":"success","session_id":"%s","result":"fixture Claude worker"}\n' "$continuation"
`
	if err := os.WriteFile(filepath.Join(workspacePath, ".team-fixture"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	for name, script := range map[string]string{"codex": codex, "claude": claude} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
	}

	service, err := agentruntime.New(store, agentcli.NewRegistry(), nil)
	if err != nil {
		t.Fatal(err)
	}
	team, err := teamruntime.New(store, service, nil)
	if err != nil {
		_ = service.Close()
		t.Fatal(err)
	}
	defer func() { team.Close(); _ = service.Close() }()
	r := Runtime{service: service, team: team, teamStore: store}

	request, err := r.RequestTeamPlan(teamruntime.PlanRequestInput{LeadAgentID: lead.ID, WorkspaceID: workspace.ID, WorkerAgentIDs: []string{a.ID, b.ID}, Goal: "Read fixture files"})
	if err != nil {
		t.Fatal(err)
	}
	wait := func(condition func() bool) {
		t.Helper()
		for deadline := time.Now().Add(8 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
			if condition() {
				return
			}
		}
		t.Fatal("timed out awaiting actual CLI fixture")
	}
	var proposal teamdomain.Snapshot
	wait(func() bool {
		result, err := r.CollectTeamPlan(request.ID)
		if err != nil {
			t.Fatal(err)
		}
		if result.Request.Status == teamdomain.Failed {
			t.Fatalf("fixture plan failed: %s", result.Request.Error)
		}
		if result.Snapshot == nil {
			return false
		}
		proposal = *result.Snapshot
		return true
	})
	if len(proposal.Attempts) != 0 || proposal.Run.Status != teamdomain.Proposed {
		t.Fatal("provider worker launched before approval")
	}
	if _, err := r.Send(request.SessionID, "illegal ordinary followup"); err == nil {
		t.Fatal("lead plan owned session writable")
	}
	revision := teamdomain.RevisePlan{RunID: proposal.Run.ID, Revision: proposal.Run.Revision, Key: "revise", Goal: "Revised fixture review"}
	for _, task := range proposal.Tasks {
		revision.Tasks = append(revision.Tasks, teamdomain.RevisionTask{ID: task.ID, WorkerAgentID: task.WorkerAgentID, Goal: task.Goal, Deliverable: task.Deliverable, Dependencies: task.Dependencies})
	}
	updated, err := r.ReviseTeamPlan(revision)
	if err != nil || updated.Run.Revision != 2 || updated.Run.Status != teamdomain.Proposed || len(updated.Attempts) != 0 || len(updated.Revisions) != 1 {
		t.Fatal(updated, err)
	}
	if _, err = r.DecideTeamRun(teamdomain.RunDecision{RunID: proposal.Run.ID, Revision: 1, Approve: true, Key: "stale-approve"}); err == nil {
		t.Fatal("stale draft approved")
	}
	if _, err := r.DecideTeamRun(teamdomain.RunDecision{RunID: updated.Run.ID, Revision: updated.Run.Revision, Approve: true, Key: "approve"}); err != nil {
		t.Fatal(err)
	}
	var snapshot teamdomain.Snapshot
	wait(func() bool {
		snapshot, err = r.GetTeamRun(proposal.Run.ID)
		if err != nil {
			t.Fatal(err)
		}
		if snapshot.Run.Status == teamdomain.Failed {
			t.Fatalf("fixture workers failed: %+v", snapshot.Tasks)
		}
		return snapshot.Run.Status == teamdomain.Completed
	})
	if len(snapshot.Attempts) != 2 || snapshot.Attempts[0].SessionID == snapshot.Attempts[1].SessionID {
		t.Fatalf("attempt correlation lost: %+v", snapshot.Attempts)
	}
	var outcomes string
	for _, task := range snapshot.Tasks {
		outcomes += task.Result
	}
	if !strings.Contains(outcomes, "fixture Codex worker") || !strings.Contains(outcomes, "fixture Claude worker") {
		t.Fatalf("actual results absent: %s", outcomes)
	}
	report, err := r.RequestTeamReport(teamdomain.RunCommand{RunID: snapshot.Run.ID, Key: "report"})
	if err != nil {
		t.Fatal(err)
	}
	wait(func() bool {
		message, err := service.TeamTurn(ctx, report.Run.ReportSessionID, report.Run.ReportTurnID)
		return err == nil && message.Status == chatstore.StatusCompleted && message.Content == "fixture lead report"
	})

	blocked, err := store.CreateTeamRun(ctx, teamdomain.CreateRun{LeadAgentID: lead.ID, WorkspaceID: workspace.ID, Goal: "Missing evidence", Tasks: []teamdomain.TaskSpec{
		{ID: "root", WorkerAgentID: a.ID, Goal: "Inspect", Deliverable: "Evidence"},
		{ID: "dependent", WorkerAgentID: b.ID, Goal: "Review", Deliverable: "Notes", Dependencies: []string{"root"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	blocked, err = store.DecideTeamRun(ctx, teamdomain.RunDecision{RunID: blocked.Run.ID, Revision: 1, Approve: true, Key: "approve-blocked-fixture"})
	if err != nil {
		t.Fatal(err)
	}
	blocked, err = store.FailTeamTask(ctx, teamdomain.TaskFailure{TaskID: blocked.Tasks[0].ID, Error: "Fixture preflight missing", Key: "blocked-fixture-failure"})
	if err != nil {
		t.Fatal(err)
	}
	skipped, err := r.SkipBlockedTeamTask(teamdomain.SkipBlockedTask{TaskID: blocked.Tasks[1].ID, Revision: 1, Key: "skip-blocked-fixture", Reason: "Owner skips absent evidence"})
	if err != nil || !skipped.Tasks[1].Skipped || skipped.Tasks[1].Status != teamdomain.Cancelled || skipped.Run.Status != teamdomain.Failed || len(skipped.Attempts) != 0 {
		t.Fatal(skipped, err)
	}
}
