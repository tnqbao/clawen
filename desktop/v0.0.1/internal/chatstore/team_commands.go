package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"gauas.local/clawen/internal/teamdomain"
)

func (s *Store) RetryTeamTask(ctx context.Context, input teamdomain.TaskCommand) (teamdomain.Snapshot, error) {
	var empty teamdomain.Snapshot
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	_, replayed, err := teamReplay(ctx, tx, input.Key, "task-retried", "", input.TaskID, "")
	if err != nil {
		return empty, err
	}
	task, err := getTeamTask(ctx, tx, input.TaskID)
	if err != nil {
		return empty, err
	}
	if replayed {
		return commitTeamSnapshot(ctx, tx, task.RunID)
	}

	run, err := getTeamRun(ctx, tx, task.RunID)
	if err != nil {
		return empty, err
	}
	if run.Status == teamdomain.Cancelled || run.Status == teamdomain.Rejected || run.Status == teamdomain.Proposed || run.ReportSessionID != "" {
		return empty, ErrConflict
	}
	if task.Skipped || (task.Status != teamdomain.Failed && task.Status != teamdomain.Cancelled && task.Status != teamdomain.Interrupted) {
		return empty, ErrConflict
	}

	now := teamNow()
	if _, err := tx.ExecContext(ctx, "UPDATE team_tasks SET status='queued',result='',error='',updated_at=? WHERE id=?", now, task.ID); err != nil {
		return empty, err
	}
	if err := recordTeamEvent(ctx, tx, run.ID, task.ID, "", "task-retried", input.Key, teamdomain.Queued, now); err != nil {
		return empty, err
	}
	if err := refreshTeamRun(ctx, tx, run.ID, now); err != nil {
		return empty, err
	}
	return commitTeamSnapshot(ctx, tx, run.ID)
}

func cancellable(status teamdomain.Status) bool {
	switch status {
	case teamdomain.Proposed, teamdomain.Queued, teamdomain.Running, teamdomain.Blocked, teamdomain.WaitingApproval:
		return true
	default:
		return false
	}
}

func liveTeamAttempt(ctx context.Context, tx *sql.Tx, taskID string) (teamdomain.Attempt, error) {
	attempt, err := scanTeamAttempt(tx.QueryRowContext(ctx,
		"SELECT "+teamAttemptColumns+" FROM task_attempts WHERE task_id=? AND status IN ('running','waiting-approval')", taskID))

	if errors.Is(err, ErrNotFound) {
		return teamdomain.Attempt{}, nil
	}

	return attempt, err
}

func cancelTeamTask(ctx context.Context, tx *sql.Tx, task teamdomain.Task, attempt teamdomain.Attempt, key string, now int64) error {
	if !cancellable(task.Status) {
		return ErrConflict
	}

	if attempt.ID != "" {
		if attempt.TaskID != task.ID || attempt.RunID != task.RunID {
			return ErrConflict
		}

		if _, err := finishAttempt(ctx, tx, attempt, teamdomain.Cancelled, attempt.Result, "", "attempt-finished", "", now); err != nil {
			return err
		}
	} else {
		if _, err := tx.ExecContext(ctx, "UPDATE team_tasks SET status='cancelled',updated_at=? WHERE id=?", now, task.ID); err != nil {
			return err
		}
	}

	return recordTeamEvent(ctx, tx, task.RunID, task.ID, attempt.ID, "task-cancelled", key, teamdomain.Cancelled, now)
}

func (s *Store) CancelTeamTask(ctx context.Context, input teamdomain.TaskCommand) (teamdomain.Snapshot, error) {
	var empty teamdomain.Snapshot
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	_, replayed, err := teamReplay(ctx, tx, input.Key, "task-cancelled", "", input.TaskID, "")
	if err != nil {
		return empty, err
	}
	task, err := getTeamTask(ctx, tx, input.TaskID)
	if err != nil {
		return empty, err
	}
	if replayed {
		return commitTeamSnapshot(ctx, tx, task.RunID)
	}
	run, err := getTeamRun(ctx, tx, task.RunID)
	if err != nil {
		return empty, err
	}
	if run.Status == teamdomain.Proposed || run.Status == teamdomain.Cancelled || run.Status == teamdomain.Rejected || run.ReportSessionID != "" {
		return empty, ErrConflict
	}

	now := teamNow()
	busy, err := teamEditInProgress(ctx, tx, run.ID, task.ID)
	if err != nil {
		return empty, err
	}
	if busy {
		return empty, ErrConflict
	}
	attempt, err := liveTeamAttempt(ctx, tx, task.ID)
	if err != nil {
		return empty, err
	}
	if err := cancelTeamTask(ctx, tx, task, attempt, input.Key, now); err != nil {
		return empty, err
	}
	if err := refreshTeamRun(ctx, tx, run.ID, now); err != nil {
		return empty, err
	}
	return commitTeamSnapshot(ctx, tx, run.ID)
}

func (s *Store) CancelTeamRun(ctx context.Context, input teamdomain.RunCommand) (teamdomain.Snapshot, error) {
	var empty teamdomain.Snapshot
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	_, replayed, err := teamReplay(ctx, tx, input.Key, "team-cancelled", input.RunID, "", "")
	if err != nil {
		return empty, err
	}
	run, err := getTeamRun(ctx, tx, input.RunID)
	if err != nil {
		return empty, err
	}
	if replayed {
		return commitTeamSnapshot(ctx, tx, run.ID)
	}
	if run.Status == teamdomain.Cancelled || run.Status == teamdomain.Rejected || run.Status == teamdomain.Completed || run.ReportSessionID != "" {
		return empty, ErrConflict
	}

	now := teamNow()
	busy, err := teamEditInProgress(ctx, tx, run.ID, "")
	if err != nil {
		return empty, err
	}
	if busy {
		return empty, ErrConflict
	}
	if err := revokeApprovals(ctx, tx, "UPDATE workspace_approvals SET status='revoked',updated_at=? WHERE run_id=? AND status IN ('proposed','approved') RETURNING "+teamApprovalColumns, []any{now, run.ID}, now); err != nil {
		return empty, err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE team_runs SET status='cancelled',updated_at=? WHERE id=?", now, run.ID); err != nil {
		return empty, err
	}
	if err := recordTeamEvent(ctx, tx, run.ID, "", "", "team-cancelled", input.Key, teamdomain.Cancelled, now); err != nil {
		return empty, err
	}

	// Descendant events are in the same transaction; no late completion can
	// overwrite a cancelled attempt or move a cancelled batch back to running.
	tasks, err := queryList(ctx, tx, "SELECT "+teamTaskColumns+" FROM team_tasks WHERE run_id=? ORDER BY position", scanTeamTask, run.ID)
	if err != nil {
		return empty, err
	}
	attempts, err := queryList(ctx, tx, "SELECT "+teamAttemptColumns+" FROM task_attempts WHERE run_id=? AND status IN ('running','waiting-approval')", scanTeamAttempt, run.ID)
	if err != nil {
		return empty, err
	}

	// The live-task unique index ensures at most one entry per task. Load once
	// for the batch instead of querying separately for every descendant.
	liveByTask := make(map[string]teamdomain.Attempt, len(attempts))
	for _, attempt := range attempts {
		liveByTask[attempt.TaskID] = attempt
	}

	for _, task := range tasks {
		if !cancellable(task.Status) {
			continue
		}
		if err := cancelTeamTask(ctx, tx, task, liveByTask[task.ID], "", now); err != nil {
			return empty, err
		}
	}
	return commitTeamSnapshot(ctx, tx, run.ID)
}

// RecoverTeamInterrupted is called only after exclusive ownership of the
// application data directory. Queued tasks remain queued; the caller must not
// automatically launch any saved run on startup.
func (s *Store) RecoverTeamInterrupted(ctx context.Context) (int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	attempts, err := queryList(ctx, tx, "SELECT "+teamAttemptColumns+" FROM task_attempts WHERE status IN ('running','waiting-approval') ORDER BY run_id,task_id,number", scanTeamAttempt)
	if err != nil {
		return 0, err
	}
	now := teamNow()
	if err := revokeApprovals(ctx, tx, "UPDATE workspace_approvals SET status='revoked',updated_at=? WHERE status IN ('proposed','approved') RETURNING "+teamApprovalColumns, []any{now}, now); err != nil {
		return 0, err
	}
	consumed, err := queryList(ctx, tx, "SELECT "+teamApprovalColumns+" FROM workspace_approvals WHERE status='consumed'", scanTeamApproval)
	if err != nil {
		return 0, err
	}
	for _, a := range consumed {
		if _, err := updateApproval(ctx, tx, a.ID, teamdomain.ApprovalRecoveryRequired, "approval-recovery-required", "", now); err != nil {
			return 0, err
		}
	}
	runs := map[string]bool{}
	for _, attempt := range attempts {
		_, err := finishAttempt(ctx, tx, attempt, teamdomain.Interrupted, attempt.Result, "Application restarted before completion.", "attempt-interrupted", "", now)
		if err != nil {
			return 0, err
		}
		runs[attempt.RunID] = true
	}
	for runID := range runs {
		if err := refreshTeamRun(ctx, tx, runID, now); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit team recovery: %w", err)
	}
	return int64(len(attempts)), nil
}

// FailTeamTask records a preflight failure without fabricating a CLI attempt.
func (s *Store) FailTeamTask(ctx context.Context, input teamdomain.TaskFailure) (teamdomain.Snapshot, error) {
	var empty teamdomain.Snapshot
	if !validNonempty(input.Error, teamdomain.MaxErrorBytes) {
		return empty, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	_, replayed, err := teamReplay(ctx, tx, input.Key, "task-failed", "", input.TaskID, "")
	if err != nil {
		return empty, err
	}
	task, err := getTeamTask(ctx, tx, input.TaskID)
	if err != nil {
		return empty, err
	}
	if replayed {
		if task.Error != input.Error {
			return empty, ErrConflict
		}
		return commitTeamSnapshot(ctx, tx, task.RunID)
	}
	if task.Status != teamdomain.Queued {
		return empty, ErrConflict
	}
	run, err := getTeamRun(ctx, tx, task.RunID)
	if err != nil {
		return empty, err
	}
	if run.Status == teamdomain.Cancelled || run.Status == teamdomain.Rejected || run.Status == teamdomain.Proposed || run.ReportSessionID != "" {
		return empty, ErrConflict
	}
	now := teamNow()
	if _, err := tx.ExecContext(ctx, "UPDATE team_tasks SET status='failed',error=?,updated_at=? WHERE id=?", input.Error, now, task.ID); err != nil {
		return empty, err
	}
	if err := recordTeamEvent(ctx, tx, run.ID, task.ID, "", "task-failed", input.Key, teamdomain.Failed, now); err != nil {
		return empty, err
	}
	if err := refreshTeamRun(ctx, tx, run.ID, now); err != nil {
		return empty, err
	}
	return commitTeamSnapshot(ctx, tx, run.ID)
}
