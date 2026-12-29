package teamedit

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
	"gauas.local/clawen/internal/workspaceedit"
)

type fixture struct {
	store     *chatstore.Store
	service   *Service
	request   Request
	filename  string
	storePath string
}

func must[T any](t *testing.T, value T, err error) T {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func completeFixture(t *testing.T, withQueuedTask bool) fixture {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	filename := filepath.Join(root, "test.txt")
	if err := os.WriteFile(filename, []byte("before\n"), 0600); err != nil {
		t.Fatal(err)
	}
	storePath := filepath.Join(t.TempDir(), "history.sqlite")
	store, err := chatstore.Open(ctx, storePath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	lead, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "Lead", Avatar: "black", Provider: "codex"})
	lead = must(t, lead, err)
	worker, err := store.CreateAgent(ctx, chatstore.AgentInput{Name: "Worker", Avatar: "orange", Provider: "codex"})
	worker = must(t, worker, err)
	project, err := store.CreateProject(ctx, chatstore.ProjectInput{Name: "Fixture", RootDir: root})
	project = must(t, project, err)
	workspaces, err := store.ListWorkspaces(ctx, project.ID)
	workspaces = must(t, workspaces, err)
	workspace := workspaces[0]
	tasks := []teamdomain.TaskSpec{{ID: "local-1", WorkerAgentID: worker.ID, Goal: "inspect", Deliverable: "report"}}
	if withQueuedTask {
		tasks = append(tasks, teamdomain.TaskSpec{ID: "local-2", WorkerAgentID: worker.ID, Goal: "inspect again", Deliverable: "report", Dependencies: []string{"local-1"}})
	}
	snapshot, err := store.CreateTeamRun(ctx, teamdomain.CreateRun{
		LeadAgentID: lead.ID, WorkspaceID: workspace.ID, Goal: "review file",
		Tasks: tasks,
	})
	snapshot = must(t, snapshot, err)
	snapshot, err = store.DecideTeamRun(ctx, teamdomain.RunDecision{RunID: snapshot.Run.ID, Revision: snapshot.Run.Revision, Approve: true, Key: "approve-run"})
	snapshot = must(t, snapshot, err)
	task := snapshot.Tasks[0]
	attempt, err := store.StartTeamAttempt(ctx, teamdomain.StartAttempt{TaskID: task.ID, Provider: "codex", Key: "attempt"})
	attempt = must(t, attempt, err)
	session, err := store.CreateTeamSession(ctx, chatstore.SessionInput{AgentID: worker.ID, WorkspaceID: workspace.ID, Provider: "codex"})
	session = must(t, session, err)
	turn, err := store.StartTurn(ctx, session.ID, "inspect")
	turn = must(t, turn, err)
	attempt, err = store.BindTeamAttempt(ctx, teamdomain.BindAttempt{AttemptID: attempt.ID, SessionID: session.ID, TurnID: turn.ID, Key: "bind"})
	attempt = must(t, attempt, err)
	if err := store.AppendAssistant(ctx, turn.ID, "Reviewed fixture"); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveProviderSession(ctx, turn.ID, "550e8400-e29b-41d4-a716-446655440000"); err != nil {
		t.Fatal(err)
	}
	if err := store.FinishTurn(ctx, turn.ID, chatstore.StatusCompleted, ""); err != nil {
		t.Fatal(err)
	}
	attempt, err = store.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: attempt.ID, Status: teamdomain.Completed, Result: "Reviewed fixture", Key: "finish"})
	attempt = must(t, attempt, err)
	return fixture{store: store, service: New(store), request: Request{
		RunID: snapshot.Run.ID, TaskID: task.ID, AttemptID: attempt.ID, Path: "test.txt", Replacement: "after\n", Key: "request-edit",
	}, filename: filename, storePath: storePath}
}

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func requestReview(t *testing.T, f fixture) Detail {
	t.Helper()
	d, err := f.service.Request(context.Background(), f.request)
	if errors.Is(err, workspaceedit.ErrUnsupported) {
		t.Skip("required local filesystem unavailable")
	}
	return must(t, d, err)
}

func lookup(d Detail) Lookup {
	return Lookup{RunID: d.RunID, ApprovalID: d.ApprovalID}
}

func approve(t *testing.T, f fixture, d Detail) Detail {
	t.Helper()
	decision, err := f.service.Decide(context.Background(), Decision{Lookup: lookup(d), ChangeHash: d.ChangeHash, Approve: true, Key: "approve-edit"})
	return must(t, decision, err)
}

func TestActualDurableReviewedEdit(t *testing.T) {
	ctx := context.Background()
	f := completeFixture(t, false)
	d := requestReview(t, f)
	if d.Status != string(teamdomain.ApprovalProposed) || len(d.Files) != 1 || d.Files[0].Before != "before\n" || d.Files[0].After != "after\n" || read(t, f.filename) != "before\n" {
		t.Fatalf("invalid review: %+v", d)
	}
	replay := requestReview(t, f)
	if replay.ApprovalID != d.ApprovalID || !replay.ExpiresAt.Equal(d.ExpiresAt) {
		t.Fatal("duplicate request changed approval or expiry")
	}
	fetched, err := f.service.Get(ctx, lookup(d))
	if fetched = must(t, fetched, err); fetched.ChangeHash != d.ChangeHash {
		t.Fatal("review hash changed")
	}
	if _, err := f.service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash}); !errors.Is(err, ErrApproval) {
		t.Fatalf("unapproved edit allowed: %v", err)
	}
	if _, err := f.service.Decide(ctx, Decision{Lookup: lookup(d), ChangeHash: "wrong", Approve: true, Key: "bad"}); !errors.Is(err, ErrApproval) {
		t.Fatalf("wrong hash decision: %v", err)
	}
	d = approve(t, f, d)
	if d.Status != string(teamdomain.ApprovalApproved) || read(t, f.filename) != "before\n" {
		t.Fatal("approval changed bytes without explicit apply")
	}
	applied, err := f.service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash})
	applied = must(t, applied, err)
	if applied.Status != string(teamdomain.ApprovalApplied) || read(t, f.filename) != "after\n" {
		t.Fatal("approved replacement not applied")
	}
	if _, err := f.service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash}); !errors.Is(err, ErrApproval) {
		t.Fatalf("replay allowed: %v", err)
	}
	snap, err := f.store.TeamSnapshot(ctx, d.RunID)
	snap = must(t, snap, err)
	if snap.Tasks[0].Status != teamdomain.Completed || snap.Attempts[0].Status != teamdomain.Completed || snap.Approvals[0].Status != teamdomain.ApprovalApplied {
		t.Fatal("post-task edit incorrectly changed task lifecycle")
	}
}

func TestStaleFileDoesNotConsumeOrWrite(t *testing.T) {
	f := completeFixture(t, false)
	d := approve(t, f, requestReview(t, f))
	if err := os.WriteFile(f.filename, []byte("external edit"), 0600); err != nil {
		t.Fatal(err)
	}
	_, err := f.service.Apply(context.Background(), ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash})
	if !errors.Is(err, workspaceedit.ErrConflict) || read(t, f.filename) != "external edit" {
		t.Fatalf("stale file overwritten: %v", err)
	}
	snap, err := f.store.TeamSnapshot(context.Background(), d.RunID)
	snap = must(t, snap, err)
	if snap.Approvals[0].Status != teamdomain.ApprovalApproved {
		t.Fatal("pre-consume conflict spent approval")
	}
}

func TestRejectSelectedAttemptAndExpiry(t *testing.T) {
	f := completeFixture(t, false)
	bad := f.request
	bad.AttemptID = "missing"
	if _, err := f.service.Request(context.Background(), bad); !errors.Is(err, ErrSelection) {
		t.Fatalf("invalid selection: %v", err)
	}
	d := requestReview(t, f)
	if !d.ExpiresAt.After(time.Now()) || d.ExpiresAt.After(time.Now().Add(16*time.Minute)) {
		t.Fatal("bad approval expiry")
	}
	rejected, err := f.service.Decide(context.Background(), Decision{Lookup: lookup(d), ChangeHash: d.ChangeHash, Approve: false, Key: "reject"})
	rejected = must(t, rejected, err)
	if rejected.Status != string(teamdomain.ApprovalRejected) {
		t.Fatal("not rejected")
	}
	if _, err := f.service.Apply(context.Background(), ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash}); !errors.Is(err, ErrApproval) {
		t.Fatal("rejected approval accepted")
	}
}

type consumeHookStore struct {
	Store
	hook func()
}

func (s consumeHookStore) ConsumeTeamApproval(ctx context.Context, input teamdomain.ApprovalConsume) (teamdomain.Approval, error) {
	approval, err := s.Store.ConsumeTeamApproval(ctx, input)
	if err == nil {
		s.hook()
	}
	return approval, err
}

func TestCancellationBeforeConsumeWins(t *testing.T) {
	ctx := context.Background()
	f := completeFixture(t, true)
	d := approve(t, f, requestReview(t, f))
	snap, err := f.store.CancelTeamRun(ctx, teamdomain.RunCommand{RunID: d.RunID, Key: "cancel-before-apply"})
	snap = must(t, snap, err)
	if snap.Run.Status != teamdomain.Cancelled {
		t.Fatal("cancel did not persist")
	}
	if _, err := f.service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash}); err == nil {
		t.Fatal("cancelled run allowed edit")
	}
	if read(t, f.filename) != "before\n" {
		t.Fatal("cancelled run modified file")
	}
}

func TestConsumedApprovalGuardsCancellation(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	f := completeFixture(t, true)
	d := approve(t, f, requestReview(t, f))
	claimed, release := make(chan struct{}), make(chan struct{})
	service := New(consumeHookStore{Store: f.store, hook: func() {
		close(claimed)
		select {
		case <-release:
		case <-ctx.Done():
		}
	}})
	result := make(chan error, 1)
	go func() {
		_, err := service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash})
		result <- err
	}()
	select {
	case <-claimed:
	case err := <-result:
		t.Fatalf("apply finished before claim: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	_, cancelErr := f.store.CancelTeamRun(ctx, teamdomain.RunCommand{RunID: d.RunID, Key: "cancel-after-claim"})
	close(release)
	if !errors.Is(cancelErr, chatstore.ErrConflict) {
		t.Fatalf("cancel won during consumed edit: %v", cancelErr)
	}
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if read(t, f.filename) != "after\n" {
		t.Fatal("claimed edit did not apply")
	}
	snap, err := f.store.TeamSnapshot(ctx, d.RunID)
	snap = must(t, snap, err)
	if snap.Approvals[0].Status != teamdomain.ApprovalApplied {
		t.Fatal("apply not finalized")
	}
}

func TestPostConsumeConflictFinalizesWithoutReplay(t *testing.T) {
	ctx := context.Background()
	f := completeFixture(t, false)
	d := approve(t, f, requestReview(t, f))
	service := New(consumeHookStore{Store: f.store, hook: func() {
		if err := os.WriteFile(f.filename, []byte("later user edit"), 0600); err != nil {
			t.Fatal(err)
		}
	}})
	_, err := service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash})
	if !errors.Is(err, workspaceedit.ErrConflict) || read(t, f.filename) != "later user edit" {
		t.Fatalf("post-claim conflict lost data: %v", err)
	}
	snap, err := f.store.TeamSnapshot(ctx, d.RunID)
	snap = must(t, snap, err)
	if snap.Approvals[0].Status != teamdomain.ApprovalApplyFailed {
		t.Fatal("consumed failure not finalized")
	}
	if _, err := service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash}); !errors.Is(err, ErrApproval) {
		t.Fatalf("spent grant replay accepted: %v", err)
	}
}

func multiFixture(t *testing.T) fixture {
	f := completeFixture(t, false)
	path := filepath.Join(filepath.Dir(f.filename), "other.txt")
	if err := os.WriteFile(path, []byte("second\n"), 0600); err != nil {
		t.Fatal(err)
	}
	f.request.Path = ""
	f.request.Replacement = ""
	f.request.Files = []FileProposal{{Path: "test.txt", Replacement: "first edited\n"}, {Path: "other.txt", Replacement: "second edited\r\n"}}
	return f
}

func TestBatchApprovalAndRevocation(t *testing.T) {
	ctx := context.Background()
	f := multiFixture(t)
	d := requestReview(t, f)
	if len(d.Files) != 2 || d.Files[0].BeforeSHA256 != workspaceedit.SHA256("before\n") || d.Files[1].AfterSHA256 != workspaceedit.SHA256("second edited\r\n") {
		t.Fatalf("wrong review hashes: %+v", d)
	}

	d = approve(t, f, d)
	revoked, err := f.service.Revoke(ctx, RevokeRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash, Key: "revoke-edit"})
	revoked = must(t, revoked, err)
	if revoked.Status != string(teamdomain.ApprovalRevoked) {
		t.Fatal("not revoked")
	}
	if _, err := f.service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash}); !errors.Is(err, ErrApproval) {
		t.Fatal(err)
	}
	if read(t, f.filename) != "before\n" || read(t, filepath.Join(filepath.Dir(f.filename), "other.txt")) != "second\n" {
		t.Fatal("revocation changed files")
	}

	f.request.Key = "new-review"
	d = requestReview(t, f)
	decision, err := f.service.Decide(ctx, Decision{Lookup: lookup(d), ChangeHash: d.ChangeHash, Approve: true, Key: "new-approval"})
	d = must(t, decision, err)
	applied, err := f.service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash})
	applied = must(t, applied, err)
	if applied.Status != string(teamdomain.ApprovalApplied) || read(t, f.filename) != "first edited\n" ||
		read(t, filepath.Join(filepath.Dir(f.filename), "other.txt")) != "second edited\r\n" {
		t.Fatal("batch did not apply exact bytes")
	}
}

func TestLegacyDurableReviewRemainsApplicable(t *testing.T) {
	ctx := context.Background()
	f := completeFixture(t, false)
	snapshot, err := f.store.TeamSnapshot(ctx, f.request.RunID)
	snapshot = must(t, snapshot, err)
	scope, err := f.service.scope(ctx, snapshot, f.request.TaskID, f.request.AttemptID)
	scope = must(t, scope, err)
	review, err := workspaceedit.Prepare(ctx, scope, workspaceedit.Proposal{Path: f.request.Path, Replacement: f.request.Replacement})
	review = must(t, review, err)
	data, err := json.Marshal(review)
	data = must(t, data, err)
	approval, err := f.store.CreateTeamApproval(ctx, teamdomain.ApprovalRequest{AttemptID: scope.AttemptID, CanonicalRoot: scope.RootPath, ChangeHash: review.ChangeHash, ReviewJSON: string(data), Key: "legacy", ExpiresAt: time.Now().Add(time.Minute)})
	approval = must(t, approval, err)
	d, err := f.service.Get(ctx, Lookup{RunID: approval.RunID, ApprovalID: approval.ID})
	d = must(t, d, err)
	if d.ChangeHash != review.ChangeHash || len(d.Files) != 1 {
		t.Fatal("legacy review changed")
	}
	d = approve(t, f, d)
	_, err = f.service.Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash})
	if err != nil || read(t, f.filename) != "after\n" {
		t.Fatalf("legacy apply failed: %v", err)
	}
}

func TestBatchRestartCannotReplayConsumedReview(t *testing.T) {
	ctx := context.Background()
	f := multiFixture(t)
	d := approve(t, f, requestReview(t, f))
	// Simulate a process interruption after a durable consume but before any
	// filesystem write. Recovery may not automatically apply the old grant.
	snap, err := f.store.TeamSnapshotForEdit(ctx, d.RunID)
	snap = must(t, snap, err)
	a := snap.Approvals[0]
	_, err = f.store.ConsumeTeamApproval(ctx, teamdomain.ApprovalConsume{ApprovalID: a.ID, WorkspaceID: a.WorkspaceID,
		AgentID: a.AgentID, TaskID: a.TaskID, AttemptID: a.AttemptID, CanonicalRoot: a.CanonicalRoot, ChangeHash: a.ChangeHash})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := chatstore.Open(ctx, f.storePath)
	reopened = must(t, reopened, err)
	defer reopened.Close()
	if _, err := reopened.RecoverTeamInterrupted(ctx); err != nil {
		t.Fatal(err)
	}
	d, err = New(reopened).Get(ctx, lookup(d))
	d = must(t, d, err)
	if d.Status != string(teamdomain.ApprovalRecoveryRequired) {
		t.Fatalf("wrong recovery status: %s", d.Status)
	}
	if _, err := New(reopened).Apply(ctx, ApplyRequest{Lookup: lookup(d), ChangeHash: d.ChangeHash}); !errors.Is(err, ErrApproval) {
		t.Fatal(err)
	}
	if read(t, f.filename) != "before\n" || read(t, filepath.Join(filepath.Dir(f.filename), "other.txt")) != "second\n" {
		t.Fatal("recovery wrote files")
	}
}
