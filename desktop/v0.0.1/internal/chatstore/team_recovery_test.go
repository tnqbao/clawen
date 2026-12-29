package chatstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"gauas.local/clawen/internal/teamdomain"
)

func TestTeamBusyWorkerAndRecovery(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	f := makeTeamFixture(t, path)
	s := f.store
	one := approveTeam(t, s, f.propose(t), "approve-one")
	two := approveTeam(t, s, f.propose(t), "approve-two")
	attempt := startAttempt(t, s, one.Tasks[0].ID, "codex", "busy-start")
	_, err := s.StartTeamAttempt(ctx, teamdomain.StartAttempt{TaskID: two.Tasks[0].ID, Provider: "codex", Key: "busy-worker"})
	wantError(t, err, ErrConflict)
	occupied, err := s.TeamOccupiedWorkers(ctx)
	must(t, err)
	if !reflect.DeepEqual(occupied, []string{f.first.ID}) {
		t.Fatal(occupied)
	}
	must(t, s.Close())
	s = openTestStore(t, path)
	n, err := s.RecoverTeamInterrupted(ctx)
	must(t, err)
	if n != 1 {
		t.Fatal(n)
	}
	n, err = s.RecoverTeamInterrupted(ctx)
	must(t, err)
	if n != 0 {
		t.Fatal(n)
	}
	snap, err := s.TeamSnapshot(ctx, one.Run.ID)
	must(t, err)
	if snap.Tasks[0].Status != teamdomain.Interrupted || snap.Tasks[1].Status != teamdomain.Blocked || snap.Tasks[2].Status != teamdomain.Blocked || snap.Attempts[0].ID != attempt.ID {
		t.Fatal(snap)
	}
	snap, err = s.TeamSnapshot(ctx, two.Run.ID)
	must(t, err)
	if snap.Tasks[0].Status != teamdomain.Queued || len(snap.Attempts) != 0 {
		t.Fatal(snap)
	}
	newAttempt := startAttempt(t, s, two.Tasks[0].ID, "codex", "new-attempt")
	snap, err = s.CancelTeamRun(ctx, teamdomain.RunCommand{RunID: two.Run.ID, Key: "cancel-all"})
	must(t, err)
	if snap.Run.Status != teamdomain.Cancelled || snap.Tasks[0].Status != teamdomain.Cancelled || snap.Tasks[1].Status != teamdomain.Cancelled || snap.Tasks[2].Status != teamdomain.Cancelled {
		t.Fatal(snap)
	}
	_, err = s.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: newAttempt.ID, Status: teamdomain.Failed, Key: "late-completion"})
	wantError(t, err, ErrConflict)
}

func approvalFixture(t *testing.T, f teamFixture, key string) (teamdomain.Snapshot, teamdomain.ApprovalRequest) {
	t.Helper()
	ctx := context.Background()
	s := f.store
	snap := approveTeam(t, s, f.propose(t), key+"approve")
	attempt := startAttempt(t, s, snap.Tasks[0].ID, "codex", key+"start")
	completeTeamProvider(t, f, attempt, f.first, key+"bind")
	_, err := s.FinishTeamAttempt(ctx, teamdomain.FinishAttempt{AttemptID: attempt.ID, Status: teamdomain.Completed, Result: "report", Key: key + "complete"})
	must(t, err)
	request := teamdomain.ApprovalRequest{AttemptID: attempt.ID, ChangeHash: strings.Repeat("a", 64), CanonicalRoot: f.workspace.Path, ReviewJSON: `{"before":"private test fixture","after":"new"}`, ExpiresAt: time.Now().Add(time.Hour), Key: key + "review"}
	return snap, request
}
func approvalConsume(a teamdomain.Approval) teamdomain.ApprovalConsume {
	return teamdomain.ApprovalConsume{ApprovalID: a.ID, WorkspaceID: a.WorkspaceID, AgentID: a.AgentID, TaskID: a.TaskID, AttemptID: a.AttemptID, CanonicalRoot: a.CanonicalRoot, ChangeHash: a.ChangeHash}
}

func TestTeamApprovalScopeAndSingleConsumption(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "history.sqlite"))
	s := f.store
	snap, request := approvalFixture(t, f, "test-")
	bad := request
	bad.CanonicalRoot = t.TempDir()
	_, err := s.CreateTeamApproval(ctx, bad)
	wantError(t, err, ErrInvalid)
	a, err := s.CreateTeamApproval(ctx, request)
	must(t, err)
	replay, err := s.CreateTeamApproval(ctx, request)
	must(t, err)
	if a.ID != replay.ID {
		t.Fatal("duplicate review")
	}
	bad = request
	bad.Key = "second-new"
	_, err = s.CreateTeamApproval(ctx, bad)
	wantError(t, err, ErrConflict)
	_, err = s.DecideTeamApproval(ctx, teamdomain.ApprovalDecision{ApprovalID: a.ID, Approve: true, Key: "approve-edit"})
	must(t, err)
	consume := approvalConsume(a)
	wrong := consume
	wrong.ChangeHash = strings.Repeat("b", 64)
	_, err = s.ConsumeTeamApproval(ctx, wrong)
	wantError(t, err, ErrConflict)
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for range 2 {
		wg.Add(1)
		go func() { defer wg.Done(); _, err := s.ConsumeTeamApproval(ctx, consume); results <- err }()
	}
	wg.Wait()
	close(results)
	var successes, conflicts int
	for err := range results {
		switch {
		case err == nil:
			successes++
		case errors.Is(err, ErrConflict):
			conflicts++
		default:
			t.Fatal(err)
		}
	}
	if successes != 1 || conflicts != 1 {
		t.Fatalf("consumption successes %d conflicts %d", successes, conflicts)
	}
	_, err = s.CancelTeamRun(ctx, teamdomain.RunCommand{RunID: snap.Run.ID, Key: "cancel-during-apply"})
	wantError(t, err, ErrConflict)
	_, err = s.FinalizeTeamApproval(ctx, teamdomain.ApprovalFinalize{ApprovalID: a.ID, Applied: true})
	must(t, err)
	_, err = s.CreateTeamApproval(ctx, bad)
	wantError(t, err, ErrConflict)
	events, err := s.TeamEvents(ctx, snap.Run.ID, 0)
	must(t, err)
	data, err := json.Marshal(events)
	must(t, err)
	if strings.Contains(string(data), "private test fixture") || strings.Contains(string(data), f.workspace.Path) {
		t.Fatal("private review data leaked to events")
	}
	after, err := s.TeamSnapshot(ctx, snap.Run.ID)
	must(t, err)
	if after.Tasks[0].Status != teamdomain.Completed || after.Approvals[0].Status != teamdomain.ApprovalApplied {
		t.Fatal(after)
	}
	_, err = s.CancelTeamRun(ctx, teamdomain.RunCommand{RunID: snap.Run.ID, Key: "cancel-after-apply"})
	must(t, err)
}

func TestTeamApprovalExpiryCancellationAndRecovery(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "history.sqlite")
	f := makeTeamFixture(t, path)
	s := f.store
	one, request := approvalFixture(t, f, "one-")
	a, err := s.CreateTeamApproval(ctx, request)
	must(t, err)
	_, err = s.DecideTeamApproval(ctx, teamdomain.ApprovalDecision{ApprovalID: a.ID, Approve: true, Key: "one-approve-edit"})
	must(t, err)
	_, err = s.CancelTeamRun(ctx, teamdomain.RunCommand{RunID: one.Run.ID, Key: "one-cancel"})
	must(t, err)
	_, err = s.ConsumeTeamApproval(ctx, approvalConsume(a))
	wantError(t, err, ErrConflict)

	two, request := approvalFixture(t, f, "two-")
	b, err := s.CreateTeamApproval(ctx, request)
	must(t, err)
	_, err = s.DecideTeamApproval(ctx, teamdomain.ApprovalDecision{ApprovalID: b.ID, Approve: true, Key: "two-approve-edit"})
	must(t, err)
	_, err = s.ConsumeTeamApproval(ctx, approvalConsume(b))
	must(t, err)
	must(t, s.Close())
	s = openTestStore(t, path)
	_, err = s.RecoverTeamInterrupted(ctx)
	must(t, err)
	snap, err := s.TeamSnapshot(ctx, two.Run.ID)
	must(t, err)
	if snap.Approvals[0].Status != teamdomain.ApprovalRecoveryRequired {
		t.Fatal(snap.Approvals)
	}
	_, err = s.ConsumeTeamApproval(ctx, approvalConsume(b))
	wantError(t, err, ErrConflict)
}

func TestTeamExpiredApproval(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "history.sqlite"))
	_, req := approvalFixture(t, f, "expires-")
	a, err := f.store.CreateTeamApproval(ctx, req)
	must(t, err)
	_, err = f.store.DecideTeamApproval(ctx, teamdomain.ApprovalDecision{ApprovalID: a.ID, Approve: true, Key: "approve-expiry"})
	must(t, err)
	_, err = f.store.db.ExecContext(ctx, "UPDATE workspace_approvals SET expires_at=? WHERE id=?", time.Now().Add(-time.Minute).UnixNano(), a.ID)
	must(t, err)
	_, err = f.store.ConsumeTeamApproval(ctx, approvalConsume(a))
	wantError(t, err, ErrConflict)
	req.Key = "replace-expired"
	req.ExpiresAt = time.Now().Add(time.Hour)
	replacement, err := f.store.CreateTeamApproval(ctx, req)
	must(t, err)
	if replacement.ID == a.ID {
		t.Fatal("expired row reused")
	}
}

func createV4Fixture(t *testing.T, path string) (Session, []Message) {
	t.Helper()
	ctx := context.Background()
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	db.SetMaxOpenConns(1)
	tx, err := db.BeginTx(ctx, nil)
	must(t, err)
	for i, migration := range [][]string{migrationV1, migrationV2, migrationV3, migrationV4} {
		must(t, applyMigration(ctx, tx, i+1, migration))
	}
	must(t, tx.Commit())
	s := &Store{db: db}
	agent := Agent{ID: "historical-agent", AgentInput: AgentInput{Name: "Historical", Avatar: "black", Provider: "codex"}}
	stamp := time.Now().UTC().UnixNano()
	_, err = db.ExecContext(ctx, `INSERT INTO agents(id,name,avatar,purpose,persona,provider,permission_mode,created_at,updated_at) VALUES(?,?,?,'','',?,'read-only',?,?)`, agent.ID, agent.Name, agent.Avatar, agent.Provider, stamp, stamp)
	must(t, err)
	workspace, err := s.CreateWorkspace(ctx, WorkspaceInput{Name: "Old Workspace", Path: t.TempDir()})
	must(t, err)
	id, err := newID()
	must(t, err)
	now := time.Now().UTC().UnixNano()
	_, err = db.ExecContext(ctx, `INSERT INTO sessions(id,agent_id,provider,working_dir,title,status,created_at,updated_at,workspace_id,personal) VALUES(?,?,?,?,'','idle',?,?,?,0)`, id, agent.ID, agent.Provider, workspace.Path, now, now, workspace.ID)
	must(t, err)
	session := Session{ID: id}
	// Create authentic v4 data using its schema rather than the current
	// StartTurn insert, which snapshots fields introduced much later.
	turn, err := newTurn(session.ID, "old chat")
	must(t, err)
	turn.User.Sequence, turn.Assistant.Sequence = 1, 2
	_, err = db.ExecContext(ctx, "UPDATE sessions SET status='running', title='old chat', updated_at=? WHERE id=?", turn.User.CreatedAt.UnixNano(), id)
	must(t, err)
	for _, m := range []Message{turn.User, turn.Assistant} {
		_, err = db.ExecContext(ctx, `INSERT INTO messages(id,session_id,turn_id,role,content,error,status,sequence,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
			m.ID, m.SessionID, m.TurnID, m.Role, m.Content, m.Error, m.Status, m.Sequence, m.CreatedAt.UnixNano(), m.UpdatedAt.UnixNano())
		must(t, err)
	}
	must(t, s.AppendAssistant(ctx, turn.ID, "old result"))
	must(t, s.SaveProviderSession(ctx, turn.ID, "historical-provider-id"))
	// Finish through the authentic v4 schema, not current remote-binding logic.
	completedAt := time.Now().UTC().UnixNano()
	_, err = db.ExecContext(ctx, "UPDATE messages SET status=?,updated_at=? WHERE turn_id=? AND role=?", StatusCompleted, completedAt, turn.ID, RoleAssistant)
	must(t, err)
	_, err = db.ExecContext(ctx, "UPDATE sessions SET status=?,updated_at=? WHERE id=?", StatusCompleted, completedAt, id)
	must(t, err)
	// Read the authentic v4 columns before the additive migration.
	var created, updated int64
	err = db.QueryRowContext(ctx, "SELECT "+strings.TrimSuffix(sessionColumns, ", sessions.team_managed, sessions.model, sessions.effort")+sessionJoin+" WHERE sessions.id=?", id).Scan(&session.ID, &session.AgentID, &session.Provider, &session.WorkingDir, &session.Title, &session.ProviderSessionID, &session.Status, &created, &updated, &session.WorkspaceID, &session.ProjectID, &session.Personal)
	must(t, err)
	session.CreatedAt, session.UpdatedAt = timestamp(created), timestamp(updated)
	rows, err := db.QueryContext(ctx, "SELECT "+strings.TrimSuffix(messageColumns, ", model, effort")+" FROM messages WHERE session_id=? ORDER BY sequence", session.ID)
	must(t, err)
	var messages []Message
	for rows.Next() {
		var m Message
		var created, updated int64
		must(t, rows.Scan(&m.ID, &m.SessionID, &m.TurnID, &m.Role, &m.Content, &m.Error, &m.Status, &m.Sequence, &created, &updated))
		m.CreatedAt, m.UpdatedAt = timestamp(created), timestamp(updated)
		messages = append(messages, m)
	}
	must(t, rows.Err())
	must(t, rows.Close())
	must(t, s.Close())
	return session, messages
}

func TestTeamMigrationV4PreservesHistoryAndRollback(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "v4.sqlite")
	session, messages := createV4Fixture(t, path)
	original := migrationV5
	migrationV5 = append(append([]string(nil), original...), "invalid fixture statement")
	_, err := Open(ctx, path)
	migrationV5 = original
	if err == nil {
		t.Fatal("injected failure should roll back")
	}
	db, err := sql.Open("sqlite", connectionURI(path))
	must(t, err)
	var v, tableCount int
	must(t, db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&v))
	must(t, db.QueryRowContext(ctx, "SELECT COUNT(*) FROM sqlite_master WHERE name='team_runs'").Scan(&tableCount))
	must(t, db.Close())
	if v != 4 || tableCount != 0 {
		t.Fatalf("failed migration changed DB: %d %d", v, tableCount)
	}
	s := openTestStore(t, path)
	got, err := s.GetSession(ctx, session.ID)
	must(t, err)
	gotMessages, err := s.ListMessages(ctx, session.ID)
	must(t, err)
	if !reflect.DeepEqual(got, session) || !reflect.DeepEqual(gotMessages, messages) {
		t.Fatal("v4 session/messages changed")
	}
	runs, err := s.ListTeamRuns(ctx, "")
	must(t, err)
	if len(runs) != 0 {
		t.Fatal("migration invented team runs")
	}
}

// Batch cancellation preloads a mix of live and queued tasks and preserves
// descendant event order and attempt attribution across idempotent replay.
func TestCancelTeamRunBatchPreservesAttemptEvents(t *testing.T) {
	ctx := context.Background()
	f := makeTeamFixture(t, filepath.Join(t.TempDir(), "cancel-batch.sqlite"))
	plan := f.plan()
	plan.Tasks[1].Dependencies = nil
	proposal, err := f.store.CreateTeamRun(ctx, plan)
	must(t, err)
	queued := approveTeam(t, f.store, proposal, "batch-approve")
	first := startAttempt(t, f.store, queued.Tasks[0].ID, f.first.Provider, "batch-start-first")
	second := startAttempt(t, f.store, queued.Tasks[1].ID, f.second.Provider, "batch-start-second")

	before, err := f.store.TeamLastSequence(ctx, queued.Run.ID)
	must(t, err)
	command := teamdomain.RunCommand{RunID: queued.Run.ID, Key: "batch-cancel"}
	cancelled, err := f.store.CancelTeamRun(ctx, command)
	must(t, err)

	if cancelled.Run.Status != teamdomain.Cancelled || len(cancelled.Attempts) != 2 {
		t.Fatal(cancelled)
	}

	for _, task := range cancelled.Tasks {
		if task.Status != teamdomain.Cancelled {
			t.Fatalf("task %s was not cancelled", task.ID)
		}
	}

	for _, attempt := range cancelled.Attempts {
		if attempt.Status != teamdomain.Cancelled {
			t.Fatalf("attempt %s was not cancelled", attempt.ID)
		}
	}

	events, err := f.store.TeamEvents(ctx, queued.Run.ID, before)
	must(t, err)
	expectedKinds := []string{"team-cancelled", "attempt-finished", "task-cancelled", "attempt-finished", "task-cancelled", "task-cancelled"}
	expectedAttempts := []string{"", first.ID, first.ID, second.ID, second.ID, ""}
	if len(events) != len(expectedKinds) {
		t.Fatal(events)
	}

	for i, event := range events {
		if event.Kind != expectedKinds[i] || event.AttemptID != expectedAttempts[i] || event.Status != teamdomain.Cancelled {
			t.Fatalf("event %d: %+v", i, event)
		}
	}

	replay, err := f.store.CancelTeamRun(ctx, command)
	must(t, err)
	cursor, err := f.store.TeamLastSequence(ctx, queued.Run.ID)
	must(t, err)
	if cursor != cancelled.LastSequence || cursor != replay.LastSequence {
		t.Fatal("replay changed event cursor")
	}

	_, err = f.store.TeamLastSequence(ctx, "missing-run")
	wantError(t, err, ErrNotFound)
}
