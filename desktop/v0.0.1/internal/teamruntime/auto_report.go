package teamruntime

import (
	"context"
	"errors"
	"strings"

	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

func hasMultipleWorkers(tasks []teamdomain.TaskSpec) bool {
	workers := make(map[string]struct{}, len(tasks))
	for _, task := range tasks {
		workers[task.WorkerAgentID] = struct{}{}
	}
	return len(workers) > 1
}

// Only runs authorized in this application lifetime can schedule a report.
// Recovery never starts a new provider request on behalf of an old run.
func (s *Service) stepAutoReports(ctx context.Context) {
	ids := make([]string, 0)
	byRun := make(map[string]string)
	for _, id := range s.planOrder {
		request := s.plans[id].request
		if request.ReportPending && request.RunID != "" {
			ids = append(ids, request.RunID)
			byRun[request.RunID] = id
		}
	}
	if len(ids) == 0 {
		return
	}
	snapshots, err := s.store.TeamSnapshots(ctx, ids)
	if err != nil {
		return
	}

	for _, snapshot := range snapshots {
		id := byRun[snapshot.Run.ID]
		plan := s.plans[id]
		s.advanceAutoReport(ctx, &plan, snapshot)
		s.plans[id] = plan
	}
}

func (s *Service) advanceAutoReport(ctx context.Context, plan *pendingPlan, snapshot teamdomain.Snapshot) {
	if snapshot.Run.ReportSessionID != "" {
		s.finishAutoReport(ctx, plan, snapshot.Run)
		return
	}

	switch snapshot.Run.Status {
	case teamdomain.Queued, teamdomain.Running, teamdomain.WaitingApproval, teamdomain.Blocked:
		return
	case teamdomain.Completed, teamdomain.Failed, teamdomain.Interrupted:
		if !hasReportEvidence(snapshot.Tasks) {
			plan.request.ReportPending = false
			return
		}
	default:
		// Includes explicit run cancellation or rejection. No extra call.
		plan.request.ReportPending = false
		return
	}

	_, err := s.startReport(ctx, teamdomain.RunCommand{RunID: snapshot.Run.ID, Key: "auto-report-" + snapshot.Run.ID}, snapshot)
	switch {
	case errors.Is(err, agentruntime.ErrCapacity):
		// Capacity rejection occurs before creation/launch; wait for a slot.
		return
	case err != nil:
		plan.request.ReportPending = false
		plan.request.ReportStatus = chatstore.StatusFailed
		plan.request.ReportError = "The team report could not start. Worker outcomes remain available."
	default:
		plan.request.ReportStatus = chatstore.StatusRunning
	}
}

func hasReportEvidence(tasks []teamdomain.Task) bool {
	for _, task := range tasks {
		if !task.Skipped && task.Status == teamdomain.Completed && strings.TrimSpace(task.Result) != "" {
			return true
		}
	}
	return false
}

func (s *Service) finishAutoReport(ctx context.Context, plan *pendingPlan, run teamdomain.Run) {
	message, err := s.runner.TeamTurn(ctx, run.ReportSessionID, run.ReportTurnID)
	if err != nil {
		return
	}
	plan.request.ReportStatus = message.Status
	if _, terminal := terminalStatus(message.Status); !terminal {
		return
	}
	plan.request.ReportPending = false
	if message.Status != chatstore.StatusCompleted {
		plan.request.ReportError = message.Error
		return
	}

	err = s.store.CommitCoordinatorReply(ctx, chatstore.CoordinatorReply{
		SourceSessionID:  plan.request.SourceSessionID,
		PlannerSessionID: run.ReportSessionID,
		PlannerTurnID:    run.ReportTurnID,
		SourceUpdatedAt:  plan.sourceUpdatedAt,
		Goal:             plan.request.Goal,
		Answer:           message.Content,
	})
	if err != nil {
		plan.request.ReportError = "The report is saved in the linked conversation but could not be added to the source chat."
		return
	}
	plan.request.ReportCommitted = true
}

// CancelPlan also owns the auto-report stage. Stop before binding prevents
// synthesis; after binding it stops only the exact linked report transcript.
func (s *Service) cancelAutoReport(ctx context.Context, plan *pendingPlan, snapshot teamdomain.Snapshot) error {
	if !plan.request.ReportPending {
		return nil
	}
	if snapshot.Run.ReportSessionID == "" {
		plan.request.ReportPending = false
		plan.request.ReportStatus = chatstore.StatusCancelled
		return nil
	}

	message, err := s.runner.TeamTurn(ctx, snapshot.Run.ReportSessionID, snapshot.Run.ReportTurnID)
	if err != nil {
		return err
	}
	if _, terminal := terminalStatus(message.Status); terminal {
		s.finishAutoReport(ctx, plan, snapshot.Run)
		return nil
	}
	return s.runner.Cancel(snapshot.Run.ReportSessionID)
}
