package chatstore

import (
	"context"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"gauas.local/clawen/internal/teamdomain"
)

const maxReviewBytes = 512 * 1024
const maxApprovalDuration = 24 * time.Hour

func validChangeHash(value string) bool {
	_, err := hex.DecodeString(value)
	return err == nil && len(value) == 64 && strings.ToLower(value) == value
}

func recordTeamApprovalEvent(ctx context.Context, tx *sql.Tx, approval teamdomain.Approval, kind, key string, now int64) error {
	if key == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		key = "event:" + id
	} else {
		key = "cmd:" + key
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO task_events(run_id,task_id,attempt_id,approval_id,kind,idempotency_key,status,created_at) VALUES(?,?,?,?,?,?,?,?)`,
		approval.RunID, approval.TaskID, approval.AttemptID, approval.ID, kind, key, approval.Status, now)
	return err
}

func (s *Store) CreateTeamApproval(ctx context.Context, input teamdomain.ApprovalRequest) (teamdomain.Approval, error) {
	var empty teamdomain.Approval
	if !validChangeHash(input.ChangeHash) || !validNonempty(input.ReviewJSON, maxReviewBytes) || !json.Valid([]byte(input.ReviewJSON)) || !validText(input.CanonicalRoot, 32768) {
		return empty, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	event, replayed, err := teamReplay(ctx, tx, input.Key, "approval-proposed", "", "", input.AttemptID)
	if err != nil {
		return empty, err
	}
	if replayed {
		a, err := getTeamApproval(ctx, tx, event.ApprovalID)
		if err != nil {
			return empty, err
		}
		if a.ChangeHash != input.ChangeHash || a.CanonicalRoot != input.CanonicalRoot || a.ReviewJSON != input.ReviewJSON || !a.ExpiresAt.Equal(input.ExpiresAt) {
			return empty, ErrConflict
		}
		return a, tx.Commit()
	}

	now := time.Now().UTC()
	if !input.ExpiresAt.After(now) || input.ExpiresAt.After(now.Add(maxApprovalDuration)) {
		return empty, ErrInvalid
	}
	attempt, err := getTeamAttempt(ctx, tx, input.AttemptID)
	if err != nil {
		return empty, err
	}
	if err := validateApprovalAttempt(ctx, tx, attempt); err != nil {
		return empty, err
	}
	run, err := getTeamRun(ctx, tx, attempt.RunID)
	if err != nil {
		return empty, err
	}
	if run.Status == teamdomain.Cancelled {
		return empty, ErrConflict
	}
	workspace, err := getWorkspace(ctx, tx, run.WorkspaceID)
	if err != nil {
		return empty, err
	}
	if workspace.ProjectID == "" || workspace.Legacy || workspace.Path != input.CanonicalRoot {
		return empty, ErrInvalid
	}

	// Expired decisions remain historical but cannot prevent a new explicit
	// review or be reused. Revoke the expired active row before creating one.
	if err := revokeExpiredApprovals(ctx, tx, attempt.ID, now.UnixNano()); err != nil {
		return empty, err
	}
	var active bool
	err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM workspace_approvals WHERE attempt_id=? AND status IN ('proposed','approved','consumed'))", attempt.ID).Scan(&active)
	if err != nil {
		return empty, err
	}
	if active {
		return empty, ErrConflict
	}
	var used bool
	err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM workspace_approvals WHERE attempt_id=? AND change_hash=? AND status IN ('consumed','applied','apply-failed','recovery-required'))", attempt.ID, input.ChangeHash).Scan(&used)
	if err != nil {
		return empty, err
	}
	if used {
		return empty, ErrConflict
	}

	id, err := newID()
	if err != nil {
		return empty, err
	}
	approval, err := scanTeamApproval(tx.QueryRowContext(ctx, `INSERT INTO workspace_approvals(id,run_id,task_id,attempt_id,workspace_id,agent_id,mode,change_hash,review_json,canonical_root,status,expires_at,created_at,updated_at)
		VALUES(?,?,?,?,?,?,'reviewed-edit',?,?,?,'proposed',?,?,?) RETURNING `+teamApprovalColumns,
		id, run.ID, attempt.TaskID, attempt.ID, workspace.ID, attempt.AgentID, input.ChangeHash, input.ReviewJSON, input.CanonicalRoot, input.ExpiresAt.UnixNano(), now.UnixNano(), now.UnixNano()))
	if err != nil {
		return empty, err
	}
	if err := recordTeamApprovalEvent(ctx, tx, approval, "approval-proposed", input.Key, now.UnixNano()); err != nil {
		return empty, err
	}
	return approval, tx.Commit()
}

func (s *Store) DecideTeamApproval(ctx context.Context, input teamdomain.ApprovalDecision) (teamdomain.Approval, error) {
	status := teamdomain.ApprovalRejected
	if input.Approve {
		status = teamdomain.ApprovalApproved
	}
	return s.transitionTeamApproval(ctx, input.ApprovalID, input.Key, status)
}

func (s *Store) RevokeTeamApproval(ctx context.Context, input teamdomain.ApprovalCommand) (teamdomain.Approval, error) {
	return s.transitionTeamApproval(ctx, input.ApprovalID, input.Key, teamdomain.ApprovalRevoked)
}

func (s *Store) transitionTeamApproval(ctx context.Context, id, key string, status teamdomain.ApprovalStatus) (teamdomain.Approval, error) {
	var empty teamdomain.Approval
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	kind := "approval-" + string(status)
	event, replayed, err := teamReplay(ctx, tx, key, kind, "", "", "")
	if err != nil {
		return empty, err
	}
	approval, err := getTeamApproval(ctx, tx, id)
	if err != nil {
		return empty, err
	}
	if replayed {
		if event.ApprovalID != approval.ID {
			return empty, ErrConflict
		}
		return approval, tx.Commit()
	}
	if approval.Status != teamdomain.ApprovalProposed && !(status == teamdomain.ApprovalRevoked && approval.Status == teamdomain.ApprovalApproved) {
		return empty, ErrConflict
	}
	now := teamNow()
	if status != teamdomain.ApprovalRevoked && approval.ExpiresAt.UnixNano() <= now {
		return empty, ErrConflict
	}
	attempt, err := getTeamAttempt(ctx, tx, approval.AttemptID)
	if err != nil {
		return empty, err
	}
	if err := validateApprovalAttempt(ctx, tx, attempt); err != nil {
		return empty, err
	}
	approval, err = updateApproval(ctx, tx, approval.ID, status, kind, key, now)
	if err != nil {
		return empty, err
	}
	return approval, tx.Commit()
}

// ConsumeTeamApproval is intentionally not idempotently successful: a
// duplicate consumption would authorize a second filesystem write. The
// reviewed-edit engine must revalidate the exact hash and safe path itself.
func (s *Store) ConsumeTeamApproval(ctx context.Context, input teamdomain.ApprovalConsume) (teamdomain.Approval, error) {
	var empty teamdomain.Approval
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	a, err := getTeamApproval(ctx, tx, input.ApprovalID)
	if err != nil {
		return empty, err
	}
	now := teamNow()
	if a.Status != teamdomain.ApprovalApproved || a.ExpiresAt.UnixNano() <= now || a.WorkspaceID != input.WorkspaceID ||
		a.AgentID != input.AgentID || a.TaskID != input.TaskID || a.AttemptID != input.AttemptID || a.CanonicalRoot != input.CanonicalRoot || a.ChangeHash != input.ChangeHash {
		return empty, fmt.Errorf("%w: edit grant unavailable or does not match exact scope", ErrConflict)
	}
	attempt, err := getTeamAttempt(ctx, tx, a.AttemptID)
	if err != nil {
		return empty, err
	}
	if err := validateApprovalAttempt(ctx, tx, attempt); err != nil {
		return empty, err
	}
	workspace, err := getWorkspace(ctx, tx, a.WorkspaceID)
	if err != nil {
		return empty, err
	}
	if workspace.ProjectID == "" || workspace.Legacy || workspace.Path != a.CanonicalRoot {
		return empty, ErrConflict
	}
	a, err = updateApproval(ctx, tx, a.ID, teamdomain.ApprovalConsumed, "approval-consumed", "", now)
	if err != nil {
		return empty, err
	}
	return a, tx.Commit()
}

func updateApproval(ctx context.Context, tx *sql.Tx, id string, status teamdomain.ApprovalStatus, kind, key string, now int64) (teamdomain.Approval, error) {
	a, err := scanTeamApproval(tx.QueryRowContext(ctx, "UPDATE workspace_approvals SET status=?,updated_at=? WHERE id=? RETURNING "+teamApprovalColumns, status, now, id))
	if err != nil {
		return a, err
	}
	return a, recordTeamApprovalEvent(ctx, tx, a, kind, key, now)
}

func revokeApprovals(ctx context.Context, tx *sql.Tx, statement string, args []any, now int64) error {
	approvals, err := queryList(ctx, tx, statement, scanTeamApproval, args...)
	if err != nil {
		return err
	}
	for _, a := range approvals {
		if err := recordTeamApprovalEvent(ctx, tx, a, "approval-revoked", "", now); err != nil {
			return err
		}
	}
	return nil
}
func revokePendingApprovals(ctx context.Context, tx *sql.Tx, attemptID string, now int64) error {
	return revokeApprovals(ctx, tx, "UPDATE workspace_approvals SET status='revoked',updated_at=? WHERE attempt_id=? AND status IN ('proposed','approved') RETURNING "+teamApprovalColumns, []any{now, attemptID}, now)
}
func revokeExpiredApprovals(ctx context.Context, tx *sql.Tx, attemptID string, now int64) error {
	return revokeApprovals(ctx, tx, "UPDATE workspace_approvals SET status='revoked',updated_at=? WHERE attempt_id=? AND status IN ('proposed','approved') AND expires_at<=? RETURNING "+teamApprovalColumns, []any{now, attemptID, now}, now)
}

// Only a current live wait-for-edit or immutable completed task can issue
// a separate reviewed edit. No provider output can grant this permission.
func validateApprovalAttempt(ctx context.Context, tx *sql.Tx, attempt teamdomain.Attempt) error {
	if attempt.Status != teamdomain.WaitingApproval && attempt.Status != teamdomain.Completed {
		return ErrConflict
	}
	var current bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM team_tasks t JOIN team_runs r ON r.id=t.run_id
 WHERE t.id=? AND t.status=? AND r.status NOT IN ('cancelled','rejected')
 AND ?=(SELECT MAX(number) FROM task_attempts WHERE task_id=t.id)
 )`, attempt.TaskID, attempt.Status, attempt.Number).Scan(&current)
	if err != nil {
		return err
	}
	if !current {
		return ErrConflict
	}
	return nil
}

// FinalizeTeamApproval records the engine's actual apply result. The
// consumed grant remains single-use regardless of success or failure.
func (s *Store) FinalizeTeamApproval(ctx context.Context, input teamdomain.ApprovalFinalize) (teamdomain.Approval, error) {
	var empty teamdomain.Approval
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	a, err := getTeamApproval(ctx, tx, input.ApprovalID)
	if err != nil {
		return empty, err
	}
	if input.Applied && input.RecoveryRequired {
		return empty, ErrInvalid
	}
	status := teamdomain.ApprovalApplyFailed
	if input.RecoveryRequired {
		status = teamdomain.ApprovalRecoveryRequired
	}
	if input.Applied {
		status = teamdomain.ApprovalApplied
	}
	if a.Status == status {
		return a, tx.Commit()
	}
	if a.Status != teamdomain.ApprovalConsumed {
		return empty, ErrConflict
	}
	a, err = updateApproval(ctx, tx, a.ID, status, "approval-"+string(status), "", teamNow())
	if err != nil {
		return empty, err
	}
	return a, tx.Commit()
}

func teamEditInProgress(ctx context.Context, tx *sql.Tx, runID, taskID string) (bool, error) {
	var busy bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM workspace_approvals WHERE run_id=? AND (?='' OR task_id=?) AND status='consumed')", runID, taskID, taskID).Scan(&busy)
	return busy, err
}
