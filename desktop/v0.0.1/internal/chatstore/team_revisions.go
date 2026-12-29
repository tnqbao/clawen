package chatstore

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"gauas.local/clawen/internal/teamdomain"
)

var revisionTaskID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// installTeamTasks is shared by initial planning and revision. Existing
// durable IDs are retained only if they belonged to the superseded proposal;
// other client-side identifiers are local references, not database IDs.
func installTeamTasks(ctx context.Context, tx *sql.Tx, runID string, tasks []teamdomain.TaskSpec, previous map[string]teamdomain.Task, now int64) error {
	ids := make(map[string]string, len(tasks))
	for position, task := range tasks {
		id, created := "", now
		if old, exists := previous[task.ID]; exists {
			id, created = old.ID, old.CreatedAt.UnixNano()
		} else {
			var err error
			id, err = newID()
			if err != nil {
				return err
			}
		}
		ids[task.ID] = id
		skills, err := json.Marshal(task.RequiredSkillIDs)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO team_tasks(id,run_id,worker_agent_id,goal,deliverable,position,status,created_at,updated_at,required_skill_ids_json,assignment_reason,worker_role)
			VALUES(?,?,?,?,?,?,'proposed',?,?,?,?,?)`, id, runID, task.WorkerAgentID, task.Goal, task.Deliverable, position, created, now, string(skills), task.AssignmentReason, task.WorkerRole)
		if err != nil {
			return err
		}
	}
	for _, task := range tasks {
		for _, dep := range task.Dependencies {
			if _, err := tx.ExecContext(ctx, "INSERT INTO team_task_dependencies(run_id,task_id,depends_on_id) VALUES(?,?,?)", runID, ids[task.ID], ids[dep]); err != nil {
				return err
			}
		}
	}
	return nil
}

func revisionHash(input teamdomain.RevisePlan) (string, error) {
	if input.Revision < 1 || !validNonempty(input.Goal, teamdomain.MaxGoalBytes) || len(input.Tasks) == 0 || len(input.Tasks) > teamdomain.MaxTasks {
		return "", ErrInvalid
	}
	for _, task := range input.Tasks {
		if !revisionTaskID.MatchString(task.ID) || !validName(task.WorkerAgentID) || !validNonempty(task.Goal, teamdomain.MaxGoalBytes) ||
			!validNonempty(task.Deliverable, teamdomain.MaxDeliverableBytes) || len(task.Dependencies) > teamdomain.MaxTasks ||
			len(task.RequiredSkillIDs) > 32 || !validText(task.AssignmentReason, teamdomain.MaxAssignmentReasonBytes) {
			return "", ErrInvalid
		}
		for _, dep := range task.Dependencies {
			if !revisionTaskID.MatchString(dep) {
				return "", ErrInvalid
			}
		}
		for _, skill := range task.RequiredSkillIDs {
			if !ValidSkillID(skill) {
				return "", ErrInvalid
			}
		}
	}

	raw, err := json.Marshal(input)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(raw)
	return hex.EncodeToString(hash[:]), nil
}

func revisionProposal(ctx context.Context, tx *sql.Tx, snapshot teamdomain.Snapshot, input teamdomain.RevisePlan) (teamdomain.CreateRun, error) {
	run := snapshot.Run
	proposal := teamdomain.CreateRun{
		LeadAgentID: run.LeadAgentID, WorkspaceID: run.WorkspaceID, LeadSessionID: run.LeadSessionID,
		ProjectRouted: run.ProjectRouted, SourceSessionID: run.SourceSessionID, Goal: strings.TrimSpace(input.Goal),
		Tasks: make([]teamdomain.TaskSpec, 0, len(input.Tasks)),
	}

	// Manual legacy plans never expand the selected worker scope.
	// For routed plans the authoritative roster is read in this transaction.
	allowed := make(map[string]Agent)
	if run.ProjectRouted {
		members, err := projectPlanRoster(ctx, tx, run.WorkspaceID, run.LeadAgentID, run.SourceSessionID)
		if err != nil {
			return proposal, err
		}
		for _, member := range members {
			allowed[member.ID] = member
		}
	} else {
		for _, old := range snapshot.Tasks {
			allowed[old.WorkerAgentID] = Agent{}
		}
	}

	for _, edit := range input.Tasks {
		worker, exists := allowed[edit.WorkerAgentID]
		if !exists {
			return proposal, fmt.Errorf("%w: worker outside permitted roster", ErrInvalid)
		}
		spec := teamdomain.TaskSpec{ID: edit.ID, WorkerAgentID: edit.WorkerAgentID, Goal: strings.TrimSpace(edit.Goal),
			Deliverable: strings.TrimSpace(edit.Deliverable), Dependencies: edit.Dependencies,
			RequiredSkillIDs: edit.RequiredSkillIDs, AssignmentReason: strings.TrimSpace(edit.AssignmentReason), WorkerRole: worker.Role}
		if run.ProjectRouted && !projectAssignmentMatches(worker, spec) {
			return proposal, fmt.Errorf("%w: invalid role or enabled skills", ErrInvalid)
		}
		proposal.Tasks = append(proposal.Tasks, spec)
	}
	if err := validateTeamPlan(proposal); err != nil {
		return proposal, err
	}
	return proposal, validateTeamIdentities(ctx, tx, proposal)
}

func (s *Store) ReviseTeamPlan(ctx context.Context, input teamdomain.RevisePlan) (teamdomain.Snapshot, error) {
	var empty teamdomain.Snapshot
	hash, err := revisionHash(input)
	if err != nil {
		return empty, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()

	_, replayed, err := teamReplay(ctx, tx, input.Key, "team-plan-revised", input.RunID, "", "")
	if err != nil {
		return empty, err
	}
	if replayed {
		var saved string
		err = tx.QueryRowContext(ctx, "SELECT command_hash FROM team_plan_revisions WHERE run_id=? AND revision=?", input.RunID, input.Revision).Scan(&saved)
		if err != nil || saved != hash {
			return empty, ErrConflict
		}
		return commitTeamSnapshot(ctx, tx, input.RunID)
	}

	snapshot, err := teamSnapshot(ctx, tx, input.RunID)
	if err != nil {
		return empty, err
	}
	run := snapshot.Run
	if run.Status != teamdomain.Proposed || run.ReportSessionID != "" || run.Revision != input.Revision ||
		run.Revision > teamdomain.MaxPlanRevisions || len(snapshot.Attempts) > 0 || len(snapshot.Approvals) > 0 {
		return empty, ErrConflict
	}

	previous := make(map[string]teamdomain.Task, len(snapshot.Tasks))
	for _, task := range snapshot.Tasks {
		if task.Status != teamdomain.Proposed {
			return empty, ErrConflict
		}
		previous[task.ID] = task
	}
	// Initial proposal and revision events are run-level; any task history
	// must not be lost through its foreign-key cascade.
	var hasTaskEvents bool
	err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM task_events WHERE run_id=? AND task_id IS NOT NULL)", run.ID).Scan(&hasTaskEvents)
	if err != nil {
		return empty, err
	}
	if hasTaskEvents {
		return empty, ErrConflict
	}

	proposal, err := revisionProposal(ctx, tx, snapshot, input)
	if err != nil {
		return empty, err
	}
	history, err := json.Marshal(snapshot.Tasks)
	if err != nil {
		return empty, err
	}
	now := teamNow()
	_, err = tx.ExecContext(ctx, `INSERT INTO team_plan_revisions(run_id,revision,goal,tasks_json,command_hash,created_at) VALUES(?,?,?,?,?,?)`,
		run.ID, run.Revision, run.Goal, string(history), hash, now)
	if err != nil {
		return empty, err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM team_tasks WHERE run_id=?", run.ID); err != nil {
		return empty, err
	}
	if err = installTeamTasks(ctx, tx, run.ID, proposal.Tasks, previous, now); err != nil {
		return empty, err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE team_runs SET goal=?,revision=revision+1,updated_at=? WHERE id=?", proposal.Goal, now, run.ID); err != nil {
		return empty, err
	}
	if err = recordTeamEvent(ctx, tx, run.ID, "", "", "team-plan-revised", input.Key, teamdomain.Proposed, now); err != nil {
		return empty, err
	}
	return commitTeamSnapshot(ctx, tx, run.ID)
}

// Skip only explicitly selected blocked work. A skip is terminal cancellation,
// not successful completion; downstream prerequisites stay unsatisfied.
func (s *Store) SkipBlockedTeamTask(ctx context.Context, input teamdomain.SkipBlockedTask) (teamdomain.Snapshot, error) {
	var empty teamdomain.Snapshot
	reason := strings.TrimSpace(input.Reason)
	if input.Revision < 1 || !validNonempty(reason, teamdomain.MaxErrorBytes) {
		return empty, ErrInvalid
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	_, replayed, err := teamReplay(ctx, tx, input.Key, "task-skipped", "", input.TaskID, "")
	if err != nil {
		return empty, err
	}
	task, err := getTeamTask(ctx, tx, input.TaskID)
	if err != nil {
		return empty, err
	}
	run, err := getTeamRun(ctx, tx, task.RunID)
	if err != nil {
		return empty, err
	}
	if run.Revision != input.Revision {
		return empty, ErrConflict
	}
	if replayed {
		if !task.Skipped || task.SkipReason != reason {
			return empty, ErrConflict
		}
		return commitTeamSnapshot(ctx, tx, run.ID)
	}
	if task.Status != teamdomain.Blocked || task.Skipped || run.ReportSessionID != "" ||
		run.Status == teamdomain.Proposed || run.Status == teamdomain.Cancelled || run.Status == teamdomain.Rejected || run.Status == teamdomain.Completed {
		return empty, ErrConflict
	}
	now := teamNow()
	if _, err = tx.ExecContext(ctx, "UPDATE team_tasks SET status='cancelled',skipped=1,skip_reason=?,updated_at=? WHERE id=?", reason, now, task.ID); err != nil {
		return empty, err
	}
	if err = recordTeamEvent(ctx, tx, run.ID, task.ID, "", "task-skipped", input.Key, teamdomain.Cancelled, now); err != nil {
		return empty, err
	}
	if err = refreshTeamRun(ctx, tx, run.ID, now); err != nil {
		return empty, err
	}
	return commitTeamSnapshot(ctx, tx, run.ID)
}
