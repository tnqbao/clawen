package chatstore

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"testing"

	"gauas.local/clawen/internal/teamdomain"
)

func reviseInput(snapshot teamdomain.Snapshot, key string) teamdomain.RevisePlan {
	input := teamdomain.RevisePlan{RunID: snapshot.Run.ID, Revision: snapshot.Run.Revision, Goal: snapshot.Run.Goal, Key: key}
	for _, task := range snapshot.Tasks {
		input.Tasks = append(input.Tasks, teamdomain.RevisionTask{ID: task.ID, WorkerAgentID: task.WorkerAgentID, Goal: task.Goal,
			Deliverable: task.Deliverable, Dependencies: task.Dependencies, RequiredSkillIDs: task.RequiredSkillIDs, AssignmentReason: task.AssignmentReason})
	}
	return input
}

func TestReviseTeamPlanPreservesHistory(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	f := makeTeamFixture(t, path)
	old := f.propose(t)
	input := reviseInput(old, "revise")
	input.Goal = "Updated review"
	input.Tasks[0].Goal = "New inspection"
	input.Tasks = input.Tasks[:2]
	input.Tasks = append(input.Tasks, teamdomain.RevisionTask{ID: "task-new", WorkerAgentID: f.first.ID, Goal: "Independent new task", Deliverable: "Notes", Dependencies: []string{old.Tasks[1].ID}})
	updated, err := f.store.ReviseTeamPlan(ctx, input)
	must(t, err)
	if updated.Run.Revision != 2 || updated.Run.Status != teamdomain.Proposed || updated.Run.Goal != "Updated review" ||
		len(updated.Attempts) != 0 || len(updated.Revisions) != 1 || updated.Revisions[0].Revision != 1 ||
		!reflect.DeepEqual(updated.Revisions[0].Tasks, old.Tasks) || updated.Revisions[0].Goal != old.Run.Goal {
		t.Fatal(updated)
	}
	if updated.Tasks[0].ID != old.Tasks[0].ID || updated.Tasks[1].ID != old.Tasks[1].ID || updated.Tasks[2].ID == "task-new" ||
		updated.Tasks[2].ID == old.Tasks[2].ID || updated.Tasks[2].Dependencies[0] != updated.Tasks[1].ID {
		t.Fatal("task identity/dependency resolution failed", updated.Tasks)
	}
	again, err := f.store.ReviseTeamPlan(ctx, input)
	must(t, err)
	if !reflect.DeepEqual(again, updated) {
		t.Fatal("replay changed state")
	}
	changed := input
	changed.Goal = "different"
	_, err = f.store.ReviseTeamPlan(ctx, changed)
	wantError(t, err, ErrConflict)
	_, err = f.store.DecideTeamRun(ctx, teamdomain.RunDecision{RunID: old.Run.ID, Revision: 1, Approve: true, Key: "old-approval"})
	wantError(t, err, ErrConflict)
	_, err = f.store.StartTeamAttempt(ctx, teamdomain.StartAttempt{TaskID: updated.Tasks[0].ID, Provider: "codex", Key: "early"})
	wantError(t, err, ErrConflict)
	events, err := f.store.TeamEvents(ctx, old.Run.ID, 0)
	must(t, err)
	if len(events) != 2 || events[0].Kind != "team-proposed" || events[1].Kind != "team-plan-revised" {
		t.Fatal(events)
	}

	must(t, f.store.Close())
	reopened := openTestStore(t, path)
	persisted, err := reopened.TeamSnapshot(ctx, old.Run.ID)
	must(t, err)
	if !reflect.DeepEqual(persisted, updated) {
		t.Fatal("revision history lost on restart")
	}
	approved := approveTeam(t, reopened, persisted, "approve-new-version")
	_, err = reopened.ReviseTeamPlan(ctx, reviseInput(approved, "late-revision"))
	wantError(t, err, ErrConflict)
}

func TestRevisionRejectsInvalidRosterSkillsAndDAG(t *testing.T) {
	ctx := context.Background()
	f, create := routedFixture(t)
	snapshot, err := f.store.CreateTeamRun(ctx, create)
	must(t, err)
	bad := reviseInput(snapshot, "wrong-role")
	bad.Tasks[0].RequiredSkillIDs = []string{"ui-design"}
	_, err = f.store.ReviseTeamPlan(ctx, bad)
	wantError(t, err, ErrInvalid)
	bad = reviseInput(snapshot, "cycle")
	bad.Tasks[0].Dependencies = []string{bad.Tasks[1].ID}
	bad.Tasks[1].Dependencies = []string{bad.Tasks[0].ID}
	_, err = f.store.ReviseTeamPlan(ctx, bad)
	wantError(t, err, ErrInvalid)
	outsider, err := f.store.CreateAgent(ctx, AgentInput{Name: "Outside", Avatar: "orange", Provider: "codex", Role: "code"})
	must(t, err)
	bad = reviseInput(snapshot, "outsider")
	bad.Tasks[0].WorkerAgentID = outsider.ID
	_, err = f.store.ReviseTeamPlan(ctx, bad)
	wantError(t, err, ErrInvalid)
	f.first.SkillIDs = []string{"debugging"}
	_, err = f.store.UpdateAgent(ctx, f.first.ID, f.first.AgentInput)
	must(t, err)
	bad = reviseInput(snapshot, "disabled")
	_, err = f.store.ReviseTeamPlan(ctx, bad)
	wantError(t, err, ErrInvalid)
	good := reviseInput(snapshot, "updated-skilled")
	good.Tasks[0].RequiredSkillIDs = []string{"debugging"}
	updated, err := f.store.ReviseTeamPlan(ctx, good)
	must(t, err)
	if updated.Run.Revision != 2 || updated.Tasks[0].WorkerRole != "code" || updated.Tasks[0].RequiredSkillIDs[0] != "debugging" || len(updated.Revisions) != 1 {
		t.Fatal(updated)
	}
	_, err = f.store.SetProjectAgents(ctx, f.workspace.ProjectID, []string{f.lead.ID, f.first.ID})
	must(t, err)
	_, err = f.store.ReviseTeamPlan(ctx, reviseInput(updated, "removed"))
	wantError(t, err, ErrInvalid)
	_, err = f.store.DecideTeamRun(ctx, teamdomain.RunDecision{RunID: updated.Run.ID, Revision: 2, Approve: true, Key: "removed-approve"})
	wantError(t, err, ErrInvalid)
}

func TestReviseAndApproveAreMutuallyExclusive(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "race.sqlite"))
	snapshot := f.propose(t)
	input := reviseInput(snapshot, "racing-revision")
	input.Goal = "Different objective"
	start := make(chan struct{})
	results := make(chan error, 2)
	go func() {
		<-start
		_, err := f.store.ReviseTeamPlan(ctx, input)
		results <- err
	}()
	go func() {
		<-start
		_, err := f.store.DecideTeamRun(ctx, teamdomain.RunDecision{RunID: snapshot.Run.ID, Revision: 1, Approve: true, Key: "racing-approval"})
		results <- err
	}()
	close(start)
	first, second := <-results, <-results
	if (first == nil) == (second == nil) {
		t.Fatal(first, second)
	}
	failure := first
	if failure == nil {
		failure = second
	}
	if !errors.Is(failure, ErrConflict) {
		t.Fatal(failure)
	}
	current, err := f.store.TeamSnapshot(ctx, snapshot.Run.ID)
	must(t, err)
	if !((current.Run.Status == teamdomain.Proposed && current.Run.Revision == 2) || (current.Run.Status == teamdomain.Queued && current.Run.Revision == 1)) {
		t.Fatal(current.Run)
	}
}

func TestSkipBlockedTasksKeepsDependenciesUnsatisfiedAfterRestart(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "skip.sqlite")
	f := makeTeamFixture(t, path)
	input := f.plan()
	input.Tasks = append(input.Tasks, teamdomain.TaskSpec{ID: "independent", WorkerAgentID: f.second.ID, Goal: "Independent check", Deliverable: "Notes"})
	snapshot, err := f.store.CreateTeamRun(ctx, input)
	must(t, err)
	snapshot = approveTeam(t, f.store, snapshot, "approve")
	_, err = f.store.SkipBlockedTeamTask(ctx, teamdomain.SkipBlockedTask{TaskID: snapshot.Tasks[1].ID, Revision: 1, Reason: "not yet blocked", Key: "early-skip"})
	wantError(t, err, ErrConflict)
	snapshot, err = f.store.FailTeamTask(ctx, teamdomain.TaskFailure{TaskID: snapshot.Tasks[0].ID, Error: "Fixture failed", Key: "fail"})
	must(t, err)
	if snapshot.Tasks[1].Status != teamdomain.Blocked || snapshot.Tasks[2].Status != teamdomain.Blocked || snapshot.Tasks[3].Status != teamdomain.Queued {
		t.Fatal(snapshot.Tasks)
	}
	skip := teamdomain.SkipBlockedTask{TaskID: snapshot.Tasks[1].ID, Revision: 1, Reason: "User chose to omit missing evidence", Key: "skip"}
	snapshot, err = f.store.SkipBlockedTeamTask(ctx, skip)
	must(t, err)
	if !snapshot.Tasks[1].Skipped || snapshot.Tasks[1].Status != teamdomain.Cancelled || snapshot.Tasks[1].SkipReason != skip.Reason ||
		snapshot.Tasks[1].Result != "" || snapshot.Tasks[2].Status != teamdomain.Blocked || snapshot.Tasks[3].Status != teamdomain.Queued {
		t.Fatal(snapshot.Tasks)
	}
	replay, err := f.store.SkipBlockedTeamTask(ctx, skip)
	must(t, err)
	if !reflect.DeepEqual(snapshot, replay) {
		t.Fatal("skip replay changed state")
	}
	bad := skip
	bad.Reason = "changed"
	_, err = f.store.SkipBlockedTeamTask(ctx, bad)
	wantError(t, err, ErrConflict)
	_, err = f.store.RetryTeamTask(ctx, teamdomain.TaskCommand{TaskID: skip.TaskID, Key: "retry-skipped"})
	wantError(t, err, ErrConflict)
	_, err = f.store.StartTeamAttempt(ctx, teamdomain.StartAttempt{TaskID: snapshot.Tasks[2].ID, Provider: "codex", Key: "blocked-start"})
	wantError(t, err, ErrConflict)

	must(t, f.store.Close())
	reopened := openTestStore(t, path)
	_, err = reopened.RecoverTeamInterrupted(ctx)
	must(t, err)
	current, err := reopened.TeamSnapshot(ctx, snapshot.Run.ID)
	must(t, err)
	if !reflect.DeepEqual(snapshot, current) {
		t.Fatal("skip/blocked state changed after recovery")
	}
	current, err = reopened.RetryTeamTask(ctx, teamdomain.TaskCommand{TaskID: current.Tasks[0].ID, Key: "retry-original"})
	must(t, err)
	if current.Tasks[2].Status != teamdomain.Blocked || !current.Tasks[1].Skipped {
		t.Fatal("skipped dependency became completed", current.Tasks)
	}
	_, err = reopened.CancelTeamRun(ctx, teamdomain.RunCommand{RunID: current.Run.ID, Key: "cancel"})
	must(t, err)
	_, err = reopened.SkipBlockedTeamTask(ctx, teamdomain.SkipBlockedTask{TaskID: current.Tasks[2].ID, Revision: 1, Reason: "late", Key: "late-skip"})
	wantError(t, err, ErrConflict)
	events, err := reopened.TeamEvents(ctx, snapshot.Run.ID, 0)
	must(t, err)
	count := 0
	for _, event := range events {
		if event.Kind == "task-skipped" {
			count++
		}
	}
	if count != 1 {
		t.Fatal(events)
	}
}
