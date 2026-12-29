package chatstore

import (
	"context"
	"fmt"
	"strings"

	"gauas.local/clawen/internal/teamdomain"
)

const MaxTeamSnapshotBatch = 64
const LeadPageSize = 12
const maxLeadPanes = 3
const maxLeadHistoryOffset = 100000
const maxOccupiedWorkers = 4096

type LeadPageRequest struct {
	SessionID string `json:"sessionId"`
	Offset    int    `json:"offset"`
}

type LeadPage struct {
	SessionID      string           `json:"sessionId"`
	Runs           []teamdomain.Run `json:"runs"`
	HasMore        bool             `json:"hasMore"`
	PlanTranscript bool             `json:"planTranscript"`
}

// ListLeadTeamRuns selects just the visible source sessions, with independent
// pages. The window projection avoids querying each session separately.
func (s *Store) ListLeadTeamRuns(ctx context.Context, requests []LeadPageRequest) ([]LeadPage, error) {
	if len(requests) == 0 {
		return []LeadPage{}, nil
	}
	if len(requests) > maxLeadPanes {
		return nil, ErrInvalid
	}
	pages := make([]LeadPage, len(requests))
	positions := make(map[string]int, len(requests))
	args := make([]any, 0, len(requests)*2)
	for i, req := range requests {
		if !validName(req.SessionID) || req.Offset < 0 || req.Offset > maxLeadHistoryOffset || req.Offset%LeadPageSize != 0 {
			return nil, ErrInvalid
		}
		if _, duplicate := positions[req.SessionID]; duplicate {
			return nil, ErrInvalid
		}
		positions[req.SessionID] = i
		pages[i] = LeadPage{SessionID: req.SessionID, Runs: []teamdomain.Run{}}
		args = append(args, req.SessionID, req.Offset)
	}

	values := strings.TrimSuffix(strings.Repeat("(?,?),", len(requests)), ",")
	query := `WITH requested(sid, skip) AS (VALUES ` + values + `),
		ranked AS (SELECT r.*, q.sid, q.skip,
		  ROW_NUMBER() OVER(PARTITION BY q.sid ORDER BY r.created_at DESC,r.id DESC) AS rn
		  FROM requested q JOIN team_runs r ON r.source_session_id=q.sid)
		SELECT sid, ` + teamRunColumns + ` FROM ranked WHERE rn>skip AND rn<=skip+?
		ORDER BY sid,rn`
	args = append(args, LeadPageSize+1)
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var sid string
		run, err := scanTeamRunPrefixed(rows, &sid)
		if err != nil {
			rows.Close()
			return nil, err
		}
		page := &pages[positions[sid]]
		if len(page.Runs) == LeadPageSize {
			page.HasMore = true
		} else {
			page.Runs = append(page.Runs, run)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}

	// A management transcript may be visible without its source chat.
	ids := make([]any, 0, len(requests))
	for _, req := range requests {
		ids = append(ids, req.SessionID)
	}
	marks := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	transcripts, err := queryList(ctx, s.db, "SELECT DISTINCT lead_session_id FROM team_runs WHERE lead_session_id IN ("+marks+")", func(row scanner) (string, error) {
		var id string
		err := row.Scan(&id)
		return id, err
	}, ids...)
	if err != nil {
		return nil, err
	}
	for _, id := range transcripts {
		pages[positions[id]].PlanTranscript = true
	}
	return pages, nil
}

func queryIDs(ids []string, limit int) ([]any, string, error) {
	if len(ids) == 0 || len(ids) > limit {
		return nil, "", ErrInvalid
	}
	args := make([]any, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if !validName(id) || seen[id] {
			return nil, "", ErrInvalid
		}
		seen[id] = true
		args = append(args, id)
	}
	return args, strings.TrimSuffix(strings.Repeat("?,", len(args)), ","), nil
}

// TeamSnapshots takes one consistent transaction and a fixed number of
// set-based queries, independent of how many requested runs are visible.
// Private reviewed file contents are not read by this UI projection.
func (s *Store) TeamSnapshots(ctx context.Context, ids []string) ([]teamdomain.Snapshot, error) {
	if len(ids) == 0 {
		return []teamdomain.Snapshot{}, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}

	defer tx.Rollback()
	snapshots, err := loadTeamSnapshots(ctx, tx, ids, approvalSummary)
	if err != nil {
		return nil, err
	}

	return snapshots, tx.Commit()
}

// loadTeamSnapshots assembles both single and batched views in one consistent
// transaction owned by the caller. Review payloads are private by default.
func loadTeamSnapshots(ctx context.Context, db teamReader, ids []string, projection reviewProjection) ([]teamdomain.Snapshot, error) {
	args, marks, err := queryIDs(ids, MaxTeamSnapshotBatch)
	if err != nil {
		return nil, err
	}

	runs, err := queryList(ctx, db, "SELECT "+teamRunColumns+" FROM team_runs WHERE id IN ("+marks+")", scanTeamRun, args...)
	if err != nil {
		return nil, err
	}
	if len(runs) != len(ids) {
		return nil, ErrNotFound
	}
	byID := make(map[string]*teamdomain.Snapshot, len(runs))
	for _, run := range runs {
		byID[run.ID] = &teamdomain.Snapshot{Run: run, Tasks: []teamdomain.Task{}, Attempts: []teamdomain.Attempt{}, Approvals: []teamdomain.Approval{}, Revisions: []teamdomain.PlanRevision{}}
	}
	tasks, err := queryList(ctx, db, "SELECT "+teamTaskColumns+" FROM team_tasks WHERE run_id IN ("+marks+") ORDER BY run_id,position", scanTeamTask, args...)
	if err != nil {
		return nil, err
	}
	type taskPosition struct {
		runID string
		index int
	}
	positions := make(map[string]taskPosition, len(tasks))
	for _, task := range tasks {
		snap := byID[task.RunID]
		positions[task.ID] = taskPosition{task.RunID, len(snap.Tasks)}
		snap.Tasks = append(snap.Tasks, task)
	}
	type dependencyRow struct{ id, target string }
	deps, err := queryList(ctx, db, "SELECT task_id,depends_on_id FROM team_task_dependencies WHERE run_id IN ("+marks+") ORDER BY task_id,depends_on_id", func(row scanner) (dependencyRow, error) {
		var d dependencyRow
		err := row.Scan(&d.id, &d.target)
		return d, err
	}, args...)
	if err != nil {
		return nil, err
	}
	for _, dep := range deps {
		pos, ok := positions[dep.id]
		if !ok {
			return nil, fmt.Errorf("%w: missing dependency task", ErrConflict)
		}
		task := &byID[pos.runID].Tasks[pos.index]
		task.Dependencies = append(task.Dependencies, dep.target)
	}
	attempts, err := queryList(ctx, db, "SELECT "+teamAttemptColumns+" FROM task_attempts WHERE run_id IN ("+marks+") ORDER BY run_id,task_id,number", scanTeamAttempt, args...)
	if err != nil {
		return nil, err
	}
	for _, item := range attempts {
		byID[item.RunID].Attempts = append(byID[item.RunID].Attempts, item)
	}

	// The projection explicitly selects or omits private review fields.
	columns := projection.columns()
	approvals, err := queryList(ctx, db, "SELECT "+columns+" FROM workspace_approvals WHERE run_id IN ("+marks+") ORDER BY run_id,created_at,id", scanTeamApproval, args...)
	if err != nil {
		return nil, err
	}
	for _, item := range approvals {
		byID[item.RunID].Approvals = append(byID[item.RunID].Approvals, item)
	}

	type revisionRow struct {
		id       string
		revision teamdomain.PlanRevision
	}
	revisions, err := queryList(ctx, db, "SELECT run_id,revision,goal,tasks_json,created_at FROM team_plan_revisions WHERE run_id IN ("+marks+") ORDER BY run_id,revision", func(row scanner) (revisionRow, error) {
		var value revisionRow
		revision, err := scanPlanRevisionPrefixed(row, &value.id)
		value.revision = revision
		return value, err
	}, args...)
	if err != nil {
		return nil, err
	}
	for _, item := range revisions {
		byID[item.id].Revisions = append(byID[item.id].Revisions, item.revision)
	}

	type sequenceRow struct {
		id       string
		sequence int64
	}
	sequences, err := queryList(ctx, db, "SELECT run_id,MAX(sequence) FROM task_events WHERE run_id IN ("+marks+") GROUP BY run_id", func(row scanner) (sequenceRow, error) {
		var value sequenceRow
		err := row.Scan(&value.id, &value.sequence)
		return value, err
	}, args...)
	if err != nil {
		return nil, err
	}
	for _, item := range sequences {
		byID[item.id].LastSequence = item.sequence
	}
	result := make([]teamdomain.Snapshot, 0, len(ids))
	for _, id := range ids {
		result = append(result, *byID[id])
	}
	return result, nil
}

// PendingTeamRuns reads one lightweight projection for all active runs.
// Full snapshots are only needed by dispatch candidates, not blocked ticks.
type PendingTeamRun struct {
	ID    string
	Ready bool
}

func (s *Store) PendingTeamRuns(ctx context.Context, ids, occupied []string) ([]PendingTeamRun, error) {
	if len(ids) == 0 {
		return []PendingTeamRun{}, nil
	}
	args, marks, err := queryIDs(ids, MaxTeamSnapshotBatch)
	if err != nil {
		return nil, err
	}
	workerFilter := ""
	if len(occupied) > 0 {
		workerArgs, workerMarks, err := queryIDs(occupied, maxOccupiedWorkers)
		if err != nil {
			return nil, err
		}
		workerFilter = " AND q.worker_agent_id NOT IN (" + workerMarks + ")"
		// The SELECT subquery placeholders precede the WHERE placeholders.
		args = append(workerArgs, args...)
	}
	query := `SELECT r.id, EXISTS(SELECT 1 FROM team_tasks q WHERE q.run_id=r.id AND q.status='queued'` + workerFilter + `
		AND NOT EXISTS(SELECT 1 FROM team_task_dependencies d JOIN team_tasks dep ON dep.id=d.depends_on_id
		 WHERE d.task_id=q.id AND dep.status<>'completed'))
		FROM team_runs r WHERE r.id IN (` + marks + `) AND r.status IN ('queued','running')
		AND EXISTS(SELECT 1 FROM team_tasks q WHERE q.run_id=r.id AND q.status='queued')`
	return queryList(ctx, s.db, query, func(row scanner) (PendingTeamRun, error) {
		var value PendingTeamRun
		err := row.Scan(&value.ID, &value.Ready)
		return value, err
	}, args...)
}

// TeamEventsBatch preserves the same per-run suffix limit as TeamEvents.
func (s *Store) TeamEventsBatch(ctx context.Context, ids []string, after int64) ([]teamdomain.Event, error) {
	if len(ids) == 0 {
		return []teamdomain.Event{}, nil
	}
	if after < 0 {
		return nil, ErrInvalid
	}
	args, marks, err := queryIDs(ids, MaxTeamSnapshotBatch)
	if err != nil {
		return nil, err
	}
	args = append(args, after)
	query := `WITH ranked AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY run_id ORDER BY sequence) AS rn
	  FROM task_events WHERE run_id IN (` + marks + `) AND sequence>?)
	  SELECT ` + teamEventColumns + ` FROM ranked WHERE rn<=1000 ORDER BY sequence`
	return queryList(ctx, s.db, query, scanTeamEvent, args...)
}
