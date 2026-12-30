package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"

	"gauas.local/clawen/internal/teamdomain"
)

func validNonempty(value string, limit int) bool {
	return strings.TrimSpace(value) != "" && validText(value, limit)
}

func validateTeamPlan(input teamdomain.CreateRun) error {
	if !validNonempty(input.Goal, teamdomain.MaxGoalBytes) || !validName(input.LeadAgentID) || !validName(input.WorkspaceID) ||
		len(input.Tasks) == 0 || len(input.Tasks) > teamdomain.MaxTasks {
		return ErrInvalid
	}
	if !input.ProjectRouted && input.SourceSessionID != "" {
		return ErrInvalid
	}
	if input.AutoDispatchReadOnly && (!input.ProjectRouted || input.SourceSessionID == "" || input.LeadSessionID == "") {
		return ErrInvalid
	}
	tasks := make(map[string]teamdomain.TaskSpec, len(input.Tasks))
	for _, task := range input.Tasks {
		if !validName(task.ID) || !validName(task.WorkerAgentID) || task.WorkerAgentID == input.LeadAgentID ||
			!validNonempty(task.Goal, teamdomain.MaxGoalBytes) || !validNonempty(task.Deliverable, teamdomain.MaxDeliverableBytes) {
			return ErrInvalid
		}
		if !input.ProjectRouted && (len(task.RequiredSkillIDs) > 0 || task.AssignmentReason != "" || task.WorkerRole != "") {
			return ErrInvalid
		}
		if _, exists := tasks[task.ID]; exists {
			return ErrInvalid
		}
		tasks[task.ID] = task
	}
	visiting, visited := map[string]bool{}, map[string]bool{}
	var visit func(string) bool
	visit = func(id string) bool {
		if visiting[id] {
			return false
		}
		if visited[id] {
			return true
		}
		task, exists := tasks[id]
		if !exists {
			return false
		}
		visiting[id] = true
		seen := map[string]bool{}
		for _, dep := range task.Dependencies {
			if seen[dep] || !visit(dep) {
				return false
			}
			seen[dep] = true
		}
		delete(visiting, id)
		visited[id] = true
		return true
	}
	for id := range tasks {
		if !visit(id) {
			return fmt.Errorf("%w: invalid task dependency graph", ErrInvalid)
		}
	}
	return nil
}

func validateTeamIdentities(ctx context.Context, tx *sql.Tx, input teamdomain.CreateRun) error {
	workspace, err := getWorkspace(ctx, tx, input.WorkspaceID)
	if err != nil {
		return err
	}
	if workspace.ProjectID == "" || workspace.Legacy {
		return fmt.Errorf("%w: select a registered project workspace", ErrInvalid)
	}
	agents := make(map[string]bool, len(input.Tasks)+1)
	if !input.ProjectRouted || input.SourceSessionID == "" {
		agents[input.LeadAgentID] = true
	}
	for _, task := range input.Tasks {
		agents[task.WorkerAgentID] = true
	}
	args := make([]any, 0, len(agents))
	for id := range agents {
		args = append(args, id)
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(args)), ",")
	rows, err := tx.QueryContext(ctx, "SELECT id FROM agents WHERE provider IN ('codex','claude') AND id IN ("+placeholders+")", args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		count++
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if count != len(agents) {
		return fmt.Errorf("%w: team requires configured agents", ErrInvalid)
	}
	if input.LeadSessionID == "" {
		return nil
	}
	var exists bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sessions s WHERE id=? AND agent_id=? AND workspace_id=? AND personal=0 AND team_managed=1 AND status='completed'
  AND NOT EXISTS(SELECT 1 FROM task_attempts WHERE session_id=s.id)
  AND NOT EXISTS(SELECT 1 FROM team_runs WHERE report_session_id=s.id))`, input.LeadSessionID, input.LeadAgentID, input.WorkspaceID).Scan(&exists)
	if err != nil {
		return err
	}
	if !exists {
		return fmt.Errorf("%w: unrelated lead session", ErrInvalid)
	}
	return nil
}

func (s *Store) CreateTeamRun(ctx context.Context, input teamdomain.CreateRun) (teamdomain.Snapshot, error) {
	var empty teamdomain.Snapshot
	if err := validateTeamPlan(input); err != nil {
		return empty, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()

	if input.LeadSessionID != "" {
		id, err := findLeadTeamRun(ctx, tx, input.LeadSessionID)
		if err != nil {
			return empty, err
		}
		if id != "" {
			snap, err := teamSnapshot(ctx, tx, id)
			if err != nil {
				return empty, err
			}
			if !sameTeamProposal(snap, input) {
				return empty, ErrConflict
			}
			var autoApproved bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM task_events WHERE run_id=? AND kind='team-auto-approved')", id).Scan(&autoApproved); err != nil {
				return empty, err
			}
			if autoApproved != input.AutoDispatchReadOnly {
				return empty, ErrConflict
			}
			return snap, tx.Commit()
		}
	}
	if err := validateTeamIdentities(ctx, tx, input); err != nil {
		return empty, err
	}
	if err := validateProjectAssignments(ctx, tx, teamdomain.Run{ProjectRouted: input.ProjectRouted, SourceSessionID: input.SourceSessionID, WorkspaceID: input.WorkspaceID, LeadAgentID: input.LeadAgentID}, input.Tasks); err != nil {
		return empty, err
	}
	runID, err := newID()
	if err != nil {
		return empty, err
	}
	now := teamNow()
	_, err = tx.ExecContext(ctx, `INSERT INTO team_runs(id,lead_agent_id,workspace_id,lead_session_id,goal,status,revision,created_at,updated_at,project_routed,source_session_id)
		VALUES(?,?,?,?,?,'proposed',1,?,?,?,?)`, runID, input.LeadAgentID, input.WorkspaceID, nullableProject(input.LeadSessionID), input.Goal, now, now, input.ProjectRouted, nullableProject(input.SourceSessionID))
	if err != nil {
		return empty, err
	}

	if err := installTeamTasks(ctx, tx, runID, input.Tasks, nil, now); err != nil {
		return empty, err
	}
	if err := recordTeamEvent(ctx, tx, runID, "", "", "team-proposed", "", teamdomain.Proposed, now); err != nil {
		return empty, err
	}
	if !input.AutoDispatchReadOnly {
		return commitTeamSnapshot(ctx, tx, runID)
	}
	if err := transitionProposal(ctx, tx, runID, "team-auto-approved", "", teamdomain.Queued, now); err != nil {
		return empty, err
	}
	return commitTeamSnapshot(ctx, tx, runID)
}

func (s *Store) DecideTeamRun(ctx context.Context, input teamdomain.RunDecision) (teamdomain.Snapshot, error) {
	var empty teamdomain.Snapshot
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	kind, status := "team-rejected", teamdomain.Rejected
	if input.Approve {
		kind, status = "team-approved", teamdomain.Queued
	}
	_, replayed, err := teamReplay(ctx, tx, input.Key, kind, input.RunID, "", "")
	if err != nil {
		return empty, err
	}
	run, err := getTeamRun(ctx, tx, input.RunID)
	if err != nil {
		return empty, err
	}
	if run.Revision != input.Revision {
		return empty, ErrConflict
	}
	if replayed {
		return commitTeamSnapshot(ctx, tx, run.ID)
	}
	if run.Status != teamdomain.Proposed {
		return empty, ErrConflict
	}

	var tasks []teamdomain.Task
	if input.Approve {
		tasks, err = queryList(ctx, tx, "SELECT "+teamTaskColumns+" FROM team_tasks WHERE run_id=? ORDER BY position", scanTeamTask, run.ID)
		if err != nil {
			return empty, err
		}

		if err := validateApprovedAssignments(ctx, tx, run, tasks); err != nil {
			return empty, err
		}
	}

	if err := transitionProposal(ctx, tx, run.ID, kind, input.Key, status, teamNow()); err != nil {
		return empty, err
	}
	return commitTeamSnapshot(ctx, tx, run.ID)
}

// Both manual and explicit auto-read-only approval use the same transactional
// transition. Only the event kind differs, so auto-dispatch cannot impersonate
// a manual approval. Queue events are inserted set-wise from validated tasks.
func transitionProposal(ctx context.Context, tx *sql.Tx, runID, kind, key string, status teamdomain.Status, now int64) error {
	if _, err := tx.ExecContext(ctx, "UPDATE team_runs SET status=?,updated_at=? WHERE id=?", status, now, runID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE team_tasks SET status=?,updated_at=? WHERE run_id=?", status, now, runID); err != nil {
		return err
	}
	if err := recordTeamEvent(ctx, tx, runID, "", "", kind, key, status, now); err != nil {
		return err
	}
	if status != teamdomain.Queued {
		return nil
	}

	_, err := tx.ExecContext(ctx, `INSERT INTO task_events(run_id,task_id,kind,idempotency_key,status,created_at)
		SELECT run_id,id,'task-queued','event:queued-'||id,?,? FROM team_tasks WHERE run_id=? ORDER BY position`, status, now, runID)
	return err
}

func validateApprovedAssignments(ctx context.Context, tx *sql.Tx, run teamdomain.Run, tasks []teamdomain.Task) error {
	if !run.ProjectRouted {
		return nil
	}

	specs := make([]teamdomain.TaskSpec, 0, len(tasks))
	for _, task := range tasks {
		specs = append(specs, assignmentSpec(task))
	}

	return validateProjectAssignments(ctx, tx, run, specs)
}

func validateTeamSession(ctx context.Context, tx *sql.Tx, workspaceID, agentID, provider, sessionID, turnID string) error {
	if !validName(sessionID) || !validName(turnID) {
		return ErrInvalid
	}
	var exists bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(
		SELECT 1 FROM sessions s JOIN messages m ON m.session_id=s.id
		WHERE s.id=? AND s.workspace_id=? AND s.agent_id=? AND s.personal=0 AND s.team_managed=1 AND m.turn_id=? AND m.role='assistant'
		AND m.status='running' AND (?='' OR s.provider=?)
		AND (SELECT COUNT(*) FROM messages WHERE session_id=s.id)=2
		AND NOT EXISTS(SELECT 1 FROM task_attempts WHERE session_id=s.id)
		AND NOT EXISTS(SELECT 1 FROM team_runs WHERE lead_session_id=s.id OR report_session_id=s.id)
	)`, sessionID, workspaceID, agentID, turnID, provider, provider).Scan(&exists)
	if err != nil {
		return err
	}
	if !exists {
		return fmt.Errorf("%w: session must contain a fresh matching team turn", ErrInvalid)
	}
	return nil
}

func (s *Store) BindTeamReport(ctx context.Context, input teamdomain.BindReport) (teamdomain.Snapshot, error) {
	var empty teamdomain.Snapshot
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, err
	}
	defer tx.Rollback()
	_, replayed, err := teamReplay(ctx, tx, input.Key, "team-report-bound", input.RunID, "", "")
	if err != nil {
		return empty, err
	}
	run, err := getTeamRun(ctx, tx, input.RunID)
	if err != nil {
		return empty, err
	}
	if replayed {
		if run.ReportSessionID != input.SessionID || run.ReportTurnID != input.TurnID {
			return empty, ErrConflict
		}
		return commitTeamSnapshot(ctx, tx, run.ID)
	}
	if run.Status != teamdomain.Completed && run.Status != teamdomain.Failed && run.Status != teamdomain.Interrupted {
		return empty, ErrConflict
	}
	if run.ReportSessionID != "" {
		return empty, ErrConflict
	}
	if err := validateTeamSession(ctx, tx, run.WorkspaceID, run.LeadAgentID, "", input.SessionID, input.TurnID); err != nil {
		return empty, err
	}

	now := teamNow()
	_, err = tx.ExecContext(ctx, "UPDATE team_runs SET report_session_id=?,report_turn_id=?,updated_at=? WHERE id=?", input.SessionID, input.TurnID, now, run.ID)
	if err != nil {
		return empty, err
	}
	if err := recordTeamEvent(ctx, tx, run.ID, "", "", "team-report-bound", input.Key, run.Status, now); err != nil {
		return empty, err
	}
	return commitTeamSnapshot(ctx, tx, run.ID)
}

func findLeadTeamRun(ctx context.Context, tx *sql.Tx, sessionID string) (string, error) {
	var id string
	err := tx.QueryRowContext(ctx, "SELECT id FROM team_runs WHERE lead_session_id=?", sessionID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

func sameTeamProposal(snapshot teamdomain.Snapshot, input teamdomain.CreateRun) bool {
	run := snapshot.Run
	if run.Goal != input.Goal || run.WorkspaceID != input.WorkspaceID || run.LeadAgentID != input.LeadAgentID || run.LeadSessionID != input.LeadSessionID || run.ProjectRouted != input.ProjectRouted || run.SourceSessionID != input.SourceSessionID || len(snapshot.Tasks) != len(input.Tasks) {
		return false
	}
	ids := make(map[string]string, len(input.Tasks))
	for i, task := range input.Tasks {
		saved := snapshot.Tasks[i]
		if saved.WorkerAgentID != task.WorkerAgentID || saved.Goal != task.Goal || saved.Deliverable != task.Deliverable || saved.WorkerRole != task.WorkerRole || saved.AssignmentReason != task.AssignmentReason || !slices.Equal(saved.RequiredSkillIDs, task.RequiredSkillIDs) {
			return false
		}
		ids[task.ID] = saved.ID
	}
	for i, task := range input.Tasks {
		deps := make([]string, 0, len(task.Dependencies))
		for _, id := range task.Dependencies {
			deps = append(deps, ids[id])
		}
		slices.Sort(deps)
		saved := slices.Clone(snapshot.Tasks[i].Dependencies)
		slices.Sort(saved)
		if !slices.Equal(deps, saved) {
			return false
		}
	}
	return true
}
