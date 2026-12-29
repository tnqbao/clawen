package chatstore

import (
	"context"
	"database/sql"
	"fmt"

	"gauas.local/clawen/internal/teamdomain"
)

func (s *Store) StartTeamAttempt(ctx context.Context, input teamdomain.StartAttempt) (teamdomain.Attempt, error) {
	var empty teamdomain.Attempt
	if input.Provider != "codex" && input.Provider != "claude" {
		return empty, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()

	event, replayed, err := teamReplay(ctx, tx, input.Key, "attempt-started", "", input.TaskID, "")
	if err != nil {
		return empty, err
	}
	if replayed {
		attempt, err := getTeamAttempt(ctx, tx, event.AttemptID)
		if err != nil {
			return empty, err
		}
		if attempt.Provider != input.Provider {
			return empty, ErrConflict
		}
		return attempt, tx.Commit()
	}

	task, err := getTeamTask(ctx, tx, input.TaskID)
	if err != nil {
		return empty, err
	}
	run, err := getTeamRun(ctx, tx, task.RunID)
	if err != nil {
		return empty, err
	}
	if task.Status != teamdomain.Queued || run.Status == teamdomain.Cancelled || run.Status == teamdomain.Rejected || run.Status == teamdomain.Proposed || run.ReportSessionID != "" {
		return empty, ErrConflict
	}

	if err := validateProjectAssignments(ctx, tx, run, []teamdomain.TaskSpec{assignmentSpec(task)}); err != nil {
		return empty, err
	}
	agent, err := getAgent(ctx, tx, task.WorkerAgentID)
	if err != nil {
		return empty, err
	}
	if agent.Provider != input.Provider {
		return empty, fmt.Errorf("%w: selected agent provider changed", ErrConflict)
	}

	var blocked, busy bool
	err = tx.QueryRowContext(ctx, `SELECT
		EXISTS(SELECT 1 FROM team_task_dependencies d JOIN team_tasks p ON p.id=d.depends_on_id
			WHERE d.task_id=? AND p.status NOT IN ('completed','report-ready','acknowledged')),
		EXISTS(SELECT 1 FROM task_attempts WHERE agent_id=? AND status IN ('running','waiting-approval'))`,
		task.ID, task.WorkerAgentID).Scan(&blocked, &busy)
	if err != nil {
		return empty, err
	}
	if blocked || busy {
		return empty, ErrConflict
	}

	id, err := newID()
	if err != nil {
		return empty, err
	}
	now := teamNow()
	attempt, err := scanTeamAttempt(tx.QueryRowContext(ctx, `INSERT INTO task_attempts(id,task_id,run_id,agent_id,provider,permission,number,status,created_at,updated_at)
		VALUES(?,?,?,?,?,'read-only',(SELECT COALESCE(MAX(number),0)+1 FROM task_attempts WHERE task_id=?),'running',?,?)
		RETURNING `+teamAttemptColumns, id, task.ID, run.ID, task.WorkerAgentID, input.Provider, task.ID, now, now))
	if err != nil {
		return empty, err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE team_tasks SET status='running',updated_at=? WHERE id=?", now, task.ID); err != nil {
		return empty, err
	}
	if err := recordTeamEvent(ctx, tx, run.ID, task.ID, attempt.ID, "attempt-started", input.Key, teamdomain.Running, now); err != nil {
		return empty, err
	}
	if err := refreshTeamRun(ctx, tx, run.ID, now); err != nil {
		return empty, err
	}
	return attempt, tx.Commit()
}

func (s *Store) BindTeamAttempt(ctx context.Context, input teamdomain.BindAttempt) (teamdomain.Attempt, error) {
	var empty teamdomain.Attempt
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	_, replayed, err := teamReplay(ctx, tx, input.Key, "attempt-bound", "", "", input.AttemptID)
	if err != nil {
		return empty, err
	}
	attempt, err := getTeamAttempt(ctx, tx, input.AttemptID)
	if err != nil {
		return empty, err
	}
	if replayed {
		if attempt.SessionID != input.SessionID || attempt.TurnID != input.TurnID {
			return empty, ErrConflict
		}
		return attempt, tx.Commit()
	}
	if attempt.Status != teamdomain.Running || attempt.SessionID != "" {
		return empty, ErrConflict
	}
	run, err := getTeamRun(ctx, tx, attempt.RunID)
	if err != nil {
		return empty, err
	}
	if run.Status == teamdomain.Cancelled {
		return empty, ErrConflict
	}
	if run.ProjectRouted {
		task, err := getTeamTask(ctx, tx, attempt.TaskID)
		if err != nil {
			return empty, err
		}
		if err = validateProjectAssignments(ctx, tx, run, []teamdomain.TaskSpec{assignmentSpec(task)}); err != nil {
			return empty, err
		}
	}
	if err := validateTeamSession(ctx, tx, run.WorkspaceID, attempt.AgentID, attempt.Provider, input.SessionID, input.TurnID); err != nil {
		return empty, err
	}

	now := teamNow()
	attempt, err = scanTeamAttempt(tx.QueryRowContext(ctx, `UPDATE task_attempts SET session_id=?,turn_id=?,updated_at=? WHERE id=? RETURNING `+teamAttemptColumns, input.SessionID, input.TurnID, now, attempt.ID))
	if err != nil {
		return empty, err
	}
	if err := recordTeamEvent(ctx, tx, attempt.RunID, attempt.TaskID, attempt.ID, "attempt-bound", input.Key, teamdomain.Running, now); err != nil {
		return empty, err
	}
	return attempt, tx.Commit()
}

func allowedFinishStatus(status teamdomain.Status) bool {
	switch status {
	case teamdomain.Completed, teamdomain.Failed, teamdomain.Cancelled, teamdomain.Interrupted, teamdomain.WaitingApproval:
		return true
	default:
		return false
	}
}

func verifySuccessfulTurn(ctx context.Context, tx *sql.Tx, attempt teamdomain.Attempt) error {
	if attempt.SessionID == "" || attempt.TurnID == "" {
		return ErrConflict
	}
	var status Status
	err := tx.QueryRowContext(ctx, "SELECT status FROM messages WHERE session_id=? AND turn_id=? AND role='assistant'", attempt.SessionID, attempt.TurnID).Scan(&status)
	if err != nil {
		return scanError(err)
	}
	if status != StatusCompleted {
		return fmt.Errorf("%w: provider turn not completed", ErrConflict)
	}
	return nil
}

func (s *Store) FinishTeamAttempt(ctx context.Context, input teamdomain.FinishAttempt) (teamdomain.Attempt, error) {
	var empty teamdomain.Attempt
	if !allowedFinishStatus(input.Status) || !validText(input.Result, teamdomain.MaxResultBytes) || !validText(input.Error, teamdomain.MaxErrorBytes) {
		return empty, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	_, replayed, err := teamReplay(ctx, tx, input.Key, "attempt-finished", "", "", input.AttemptID)
	if err != nil {
		return empty, err
	}
	attempt, err := getTeamAttempt(ctx, tx, input.AttemptID)
	if err != nil {
		return empty, err
	}
	if replayed {
		// Return the current durable attempt on exact replay; no event or state is rewritten.
		if attempt.Status != input.Status || attempt.Result != input.Result || attempt.Error != input.Error {
			return empty, ErrConflict
		}
		return attempt, tx.Commit()
	}
	if attempt.Status != teamdomain.Running && attempt.Status != teamdomain.WaitingApproval {
		return empty, ErrConflict
	}
	if attempt.Status == teamdomain.WaitingApproval && input.Status == teamdomain.WaitingApproval {
		return empty, ErrConflict
	}

	run, err := getTeamRun(ctx, tx, attempt.RunID)
	if err != nil {
		return empty, err
	}
	if run.Status == teamdomain.Cancelled {
		return empty, ErrConflict
	}
	if input.Status == teamdomain.Completed || input.Status == teamdomain.WaitingApproval {
		if err := verifySuccessfulTurn(ctx, tx, attempt); err != nil {
			return empty, err
		}
	}
	busy, err := teamEditInProgress(ctx, tx, attempt.RunID, attempt.TaskID)
	if err != nil {
		return empty, err
	}
	if busy {
		return empty, ErrConflict
	}
	if attempt.Status == teamdomain.WaitingApproval && input.Status == teamdomain.Completed {
		var consumed bool
		err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM workspace_approvals WHERE attempt_id=? AND status='applied')", attempt.ID).Scan(&consumed)
		if err != nil {
			return empty, err
		}
		if !consumed {
			return empty, fmt.Errorf("%w: reviewed edit not applied", ErrConflict)
		}
	}

	now := teamNow()
	attempt, err = finishAttempt(ctx, tx, attempt, input.Status, input.Result, input.Error, "attempt-finished", input.Key, now)
	if err != nil {
		return empty, err
	}
	if err := refreshTeamRun(ctx, tx, attempt.RunID, now); err != nil {
		return empty, err
	}
	return attempt, tx.Commit()
}

func finishAttempt(ctx context.Context, tx *sql.Tx, attempt teamdomain.Attempt, status teamdomain.Status, result, detail, kind, key string, now int64) (teamdomain.Attempt, error) {
	updated, err := scanTeamAttempt(tx.QueryRowContext(ctx, `UPDATE task_attempts SET status=?,result=?,error=?,updated_at=? WHERE id=? RETURNING `+teamAttemptColumns,
		status, result, detail, now, attempt.ID))
	if err != nil {
		return updated, err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE team_tasks SET status=?,result=?,error=?,updated_at=? WHERE id=?", status, result, detail, now, attempt.TaskID); err != nil {
		return updated, err
	}
	if status != teamdomain.WaitingApproval {
		if err := revokePendingApprovals(ctx, tx, attempt.ID, now); err != nil {
			return updated, err
		}
	}
	err = recordTeamEvent(ctx, tx, attempt.RunID, attempt.TaskID, attempt.ID, kind, key, status, now)
	return updated, err
}

func refreshDependencies(ctx context.Context, tx *sql.Tx, runID string, now int64) error {
	// Compute transitive blockers with a recursive UNION, not one query per task.
	statement := `WITH RECURSIVE blocked(id) AS (
		SELECT d.task_id FROM team_task_dependencies d JOIN team_tasks p ON p.id=d.depends_on_id
			WHERE d.run_id=? AND p.status IN ('failed','cancelled','interrupted','rejected')
		UNION
		SELECT d.task_id FROM team_task_dependencies d JOIN blocked b ON b.id=d.depends_on_id WHERE d.run_id=?
	)
	UPDATE team_tasks SET status=CASE WHEN id IN (SELECT id FROM blocked) THEN 'blocked' ELSE 'queued' END,updated_at=?
	WHERE run_id=? AND ((status='queued' AND id IN (SELECT id FROM blocked)) OR (status='blocked' AND id NOT IN (SELECT id FROM blocked)))
	RETURNING ` + teamTaskColumns
	tasks, err := queryList(ctx, tx, statement, scanTeamTask, runID, runID, now, runID)
	if err != nil {
		return err
	}
	for _, task := range tasks {
		kind := "task-queued"
		if task.Status == teamdomain.Blocked {
			kind = "task-blocked"
		}
		if err := recordTeamEvent(ctx, tx, runID, task.ID, "", kind, "", task.Status, now); err != nil {
			return err
		}
	}
	return nil
}

func refreshTeamRun(ctx context.Context, tx *sql.Tx, runID string, now int64) error {
	run, err := getTeamRun(ctx, tx, runID)
	if err != nil {
		return err
	}
	if run.Status == teamdomain.Cancelled || run.Status == teamdomain.Rejected || run.Status == teamdomain.Proposed {
		return nil
	}
	if err := refreshDependencies(ctx, tx, runID, now); err != nil {
		return err
	}

	var running, queued, waiting, failed, interrupted int
	err = tx.QueryRowContext(ctx, `SELECT
		COUNT(CASE WHEN status='running' THEN 1 END),
		COUNT(CASE WHEN status='queued' THEN 1 END),
		COUNT(CASE WHEN status='waiting-approval' THEN 1 END),
		COUNT(CASE WHEN status IN ('failed','cancelled','rejected','blocked') THEN 1 END),
		COUNT(CASE WHEN status='interrupted' THEN 1 END)
		FROM team_tasks WHERE run_id=?`, runID).Scan(&running, &queued, &waiting, &failed, &interrupted)
	if err != nil {
		return err
	}

	status := teamdomain.Completed
	switch {
	case running > 0:
		status = teamdomain.Running
	case queued > 0:
		status = teamdomain.Queued
	case waiting > 0:
		status = teamdomain.WaitingApproval
	case interrupted > 0:
		status = teamdomain.Interrupted
	case failed > 0:
		status = teamdomain.Failed
	}
	if _, err := tx.ExecContext(ctx, "UPDATE team_runs SET status=?,updated_at=? WHERE id=?", status, now, runID); err != nil {
		return err
	}
	if run.Status != status {
		return recordTeamEvent(ctx, tx, runID, "", "", "team-status", "", status, now)
	}
	return nil
}
