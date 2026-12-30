package chatstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"gauas.local/clawen/internal/teamdomain"
)

type teamReader interface {
	queryer
	rowsQueryer
}

const teamRunColumns = `id,lead_agent_id,workspace_id,COALESCE(lead_session_id,''),COALESCE(report_session_id,''),COALESCE(report_turn_id,''),goal,status,revision,created_at,updated_at,project_routed,COALESCE(source_session_id,'')`
const teamTaskColumns = `id,run_id,worker_agent_id,goal,deliverable,position,status,result,error,created_at,updated_at,required_skill_ids_json,assignment_reason,worker_role,skipped,skip_reason`
const teamAttemptColumns = `id,task_id,run_id,agent_id,provider,COALESCE(session_id,''),COALESCE(turn_id,''),permission,result,error,number,status,created_at,updated_at`
const teamEventColumns = `sequence,run_id,COALESCE(task_id,''),COALESCE(attempt_id,''),COALESCE(approval_id,''),kind,idempotency_key,status,created_at`
const teamApprovalPrefix = `id,run_id,task_id,attempt_id,workspace_id,agent_id,mode,change_hash,`
const teamApprovalSuffix = `,status,expires_at,created_at,updated_at`
const teamApprovalColumns = teamApprovalPrefix + `review_json,canonical_root` + teamApprovalSuffix
const teamApprovalSummaryColumns = teamApprovalPrefix + `'', ''` + teamApprovalSuffix

type reviewProjection bool

const (
	approvalSummary reviewProjection = false
	approvalPrivate reviewProjection = true
)

func (projection reviewProjection) columns() string {
	if projection == approvalPrivate {
		return teamApprovalColumns
	}

	return teamApprovalSummaryColumns
}

func scanTeamRun(row scanner) (teamdomain.Run, error) { return scanTeamRunPrefixed(row) }

func scanTeamRunPrefixed(row scanner, prefix ...any) (teamdomain.Run, error) {
	var v teamdomain.Run
	var created, updated int64
	fields := append(prefix, &v.ID, &v.LeadAgentID, &v.WorkspaceID, &v.LeadSessionID, &v.ReportSessionID, &v.ReportTurnID, &v.Goal, &v.Status, &v.Revision, &created, &updated, &v.ProjectRouted, &v.SourceSessionID)
	err := row.Scan(fields...)
	v.CreatedAt, v.UpdatedAt = timestamp(created), timestamp(updated)
	return v, scanError(err)
}

func scanTeamTask(row scanner) (teamdomain.Task, error) {
	var v teamdomain.Task
	var skillJSON string
	var created, updated int64
	err := row.Scan(&v.ID, &v.RunID, &v.WorkerAgentID, &v.Goal, &v.Deliverable, &v.Position, &v.Status, &v.Result, &v.Error, &created, &updated, &skillJSON, &v.AssignmentReason, &v.WorkerRole, &v.Skipped, &v.SkipReason)
	if err == nil {
		err = json.Unmarshal([]byte(skillJSON), &v.RequiredSkillIDs)
	}
	v.CreatedAt, v.UpdatedAt = timestamp(created), timestamp(updated)
	v.Dependencies = make([]string, 0)
	return v, scanError(err)
}

func scanPlanRevisionPrefixed(row scanner, prefix ...any) (teamdomain.PlanRevision, error) {
	var value teamdomain.PlanRevision
	var raw string
	var created int64

	err := row.Scan(append(prefix, &value.Revision, &value.Goal, &raw, &created)...)
	if err == nil {
		err = json.Unmarshal([]byte(raw), &value.Tasks)
	}
	value.CreatedAt = timestamp(created)
	return value, scanError(err)
}

func scanTeamAttempt(row scanner) (teamdomain.Attempt, error) {
	var v teamdomain.Attempt
	var created, updated int64
	err := row.Scan(&v.ID, &v.TaskID, &v.RunID, &v.AgentID, &v.Provider, &v.SessionID, &v.TurnID, &v.Permission, &v.Result, &v.Error, &v.Number, &v.Status, &created, &updated)
	v.CreatedAt, v.UpdatedAt = timestamp(created), timestamp(updated)
	return v, scanError(err)
}

func scanTeamEvent(row scanner) (teamdomain.Event, error) {
	var v teamdomain.Event
	var created int64
	err := row.Scan(&v.Sequence, &v.RunID, &v.TaskID, &v.AttemptID, &v.ApprovalID, &v.Kind, &v.IdempotencyKey, &v.Status, &created)
	v.CreatedAt = timestamp(created)
	return v, scanError(err)
}

func scanTeamApproval(row scanner) (teamdomain.Approval, error) {
	var v teamdomain.Approval
	var expires, created, updated int64
	err := row.Scan(&v.ID, &v.RunID, &v.TaskID, &v.AttemptID, &v.WorkspaceID, &v.AgentID, &v.Mode, &v.ChangeHash, &v.ReviewJSON, &v.CanonicalRoot, &v.Status, &expires, &created, &updated)
	v.ExpiresAt, v.CreatedAt, v.UpdatedAt = timestamp(expires), timestamp(created), timestamp(updated)
	return v, scanError(err)
}

func getTeamRun(ctx context.Context, db queryer, id string) (teamdomain.Run, error) {
	return scanTeamRun(db.QueryRowContext(ctx, "SELECT "+teamRunColumns+" FROM team_runs WHERE id=?", id))
}

func getTeamTask(ctx context.Context, db queryer, id string) (teamdomain.Task, error) {
	return scanTeamTask(db.QueryRowContext(ctx, "SELECT "+teamTaskColumns+" FROM team_tasks WHERE id=?", id))
}

func getTeamAttempt(ctx context.Context, db queryer, id string) (teamdomain.Attempt, error) {
	return scanTeamAttempt(db.QueryRowContext(ctx, "SELECT "+teamAttemptColumns+" FROM task_attempts WHERE id=?", id))
}

func getTeamApproval(ctx context.Context, db queryer, id string) (teamdomain.Approval, error) {
	return scanTeamApproval(db.QueryRowContext(ctx, "SELECT "+teamApprovalColumns+" FROM workspace_approvals WHERE id=?", id))
}

func (s *Store) ListTeamRuns(ctx context.Context, workspaceID string) ([]teamdomain.Run, error) {
	statement := "SELECT " + teamRunColumns + " FROM team_runs"
	if workspaceID == "" {
		return queryList(ctx, s.db, statement+" ORDER BY updated_at DESC,id", scanTeamRun)
	}
	return queryList(ctx, s.db, statement+" WHERE workspace_id=? ORDER BY updated_at DESC,id", scanTeamRun, workspaceID)
}

// TeamSnapshot returns a consistent summary; private reviewed file contents
// are excluded at the SQL boundary, including for scheduler and UI callers.
func (s *Store) TeamSnapshot(ctx context.Context, runID string) (teamdomain.Snapshot, error) {
	return s.readTeamSnapshot(ctx, runID, approvalSummary)
}

// TeamSnapshotForEdit is the explicit private review projection for teamedit.
// It must not be returned by normal runtime/UI snapshot endpoints.
func (s *Store) TeamSnapshotForEdit(ctx context.Context, runID string) (teamdomain.Snapshot, error) {
	return s.readTeamSnapshot(ctx, runID, approvalPrivate)
}

func (s *Store) readTeamSnapshot(ctx context.Context, runID string, projection reviewProjection) (teamdomain.Snapshot, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}

	defer tx.Rollback()
	snapshot, err := loadTeamSnapshot(ctx, tx, runID, projection)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}

	return snapshot, tx.Commit()
}

func teamSnapshot(ctx context.Context, db teamReader, runID string) (teamdomain.Snapshot, error) {
	return loadTeamSnapshot(ctx, db, runID, approvalSummary)
}

func loadTeamSnapshot(ctx context.Context, db teamReader, runID string, projection reviewProjection) (teamdomain.Snapshot, error) {
	snapshots, err := loadTeamSnapshots(ctx, db, []string{runID}, projection)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}

	return snapshots[0], nil
}

func commitTeamSnapshot(ctx context.Context, tx *sql.Tx, runID string) (teamdomain.Snapshot, error) {
	snap, err := teamSnapshot(ctx, tx, runID)
	if err != nil {
		return snap, err
	}
	return snap, tx.Commit()
}

// TeamLastSequence returns a run's event cursor without loading its tasks,
// attempts or approvals. A missing run is still reported as not found.
func (s *Store) TeamLastSequence(ctx context.Context, runID string) (int64, error) {
	var sequence int64
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE(
        (SELECT MAX(sequence) FROM task_events WHERE run_id=team_runs.id),0)
        FROM team_runs WHERE id=?`, runID).Scan(&sequence)

	return sequence, scanError(err)
}

// TeamEvents returns the next page of committed, sanitized state events.
func (s *Store) TeamEvents(ctx context.Context, runID string, after int64) ([]teamdomain.Event, error) {
	if after < 0 {
		return nil, ErrInvalid
	}
	return queryList(ctx, s.db, "SELECT "+teamEventColumns+" FROM task_events WHERE run_id=? AND sequence>? ORDER BY sequence LIMIT 1000", scanTeamEvent, runID, after)
}

func validTeamKey(key string) bool {
	return key != "" && len(key) <= 128 && validText(key, 128) && strings.TrimSpace(key) == key
}

func teamReplay(ctx context.Context, tx *sql.Tx, key, kind, runID, taskID, attemptID string) (teamdomain.Event, bool, error) {
	if !validTeamKey(key) {
		return teamdomain.Event{}, false, ErrInvalid
	}
	e, err := scanTeamEvent(tx.QueryRowContext(ctx, "SELECT "+teamEventColumns+" FROM task_events WHERE idempotency_key=?", "cmd:"+key))
	if errors.Is(err, ErrNotFound) {
		return teamdomain.Event{}, false, nil
	}
	if err != nil {
		return e, false, err
	}
	if e.Kind != kind || (runID != "" && e.RunID != runID) || (taskID != "" && e.TaskID != taskID) || (attemptID != "" && e.AttemptID != attemptID) {
		return e, false, fmt.Errorf("%w: idempotency key reused for another operation", ErrConflict)
	}
	return e, true, nil
}

func recordTeamEvent(ctx context.Context, tx *sql.Tx, runID, taskID, attemptID, kind, key string, status teamdomain.Status, now int64) error {
	if key == "" {
		id, err := newID()
		if err != nil {
			return err
		}
		key = "event:" + id
	} else {
		key = "cmd:" + key
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO task_events(run_id,task_id,attempt_id,kind,idempotency_key,status,created_at) VALUES(?,?,?,?,?,?,?)`,
		runID, nullableProject(taskID), nullableProject(attemptID), kind, key, status, now)
	return err
}

func teamNow() int64 { return time.Now().UTC().UnixNano() }

// TeamOccupiedWorkers returns the durable live-worker set in one ordered query.
func (s *Store) TeamOccupiedWorkers(ctx context.Context) ([]string, error) {
	return queryList(ctx, s.db, "SELECT DISTINCT agent_id FROM task_attempts WHERE status IN ('running','waiting-approval') ORDER BY agent_id", func(row scanner) (string, error) { var id string; err := row.Scan(&id); return id, err })
}

// TeamCommandExists lets the scheduler distinguish durable command replay
// after restart from a fresh explicit activation.
func (s *Store) TeamCommandExists(ctx context.Context, key string) (bool, error) {
	if !validTeamKey(key) {
		return false, ErrInvalid
	}
	var exists bool
	err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM task_events WHERE idempotency_key=?)", "cmd:"+key).Scan(&exists)
	return exists, err
}

func (s *Store) TeamTaskRunID(ctx context.Context, taskID string) (string, error) {
	var id string
	err := s.db.QueryRowContext(ctx, "SELECT run_id FROM team_tasks WHERE id=?", taskID).Scan(&id)
	return id, scanError(err)
}
