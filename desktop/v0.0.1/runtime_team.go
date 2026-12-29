package main

import (
	"context"
	"errors"
	"time"

	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
	"gauas.local/clawen/internal/teamruntime"
)

const teamEventTopic = "clawen:team-event"

var errTeamUnavailable = errors.New("Team runtime unavailable. Restart Clawen and check its local data directory.")

func (r *Runtime) readyTeam() (*teamruntime.Service, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.startupErr != nil {
		return nil, r.startupErr
	}
	if r.team == nil {
		return nil, errTeamUnavailable
	}
	return r.team, nil
}

func teamCall[T any](r *Runtime, call func(context.Context, *teamruntime.Service) (T, error)) (T, error) {
	var zero T
	service, err := r.readyTeam()
	if err != nil {
		return zero, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	result, err := call(ctx, service)
	return redactTeamResult(result), safeTeamError(err)
}

// Snapshots expose approval metadata, not sensitive patch payloads or local
// canonical paths. The explicit reviewed-edit view retrieves one approval.
func redactSnapshot(snapshot teamdomain.Snapshot) teamdomain.Snapshot {
	for i := range snapshot.Approvals {
		snapshot.Approvals[i].ReviewJSON = ""
		snapshot.Approvals[i].CanonicalRoot = ""
	}
	return snapshot
}

func redactTeamResult[T any](value T) T {
	switch result := any(value).(type) {
	case teamdomain.Snapshot:
		return any(redactSnapshot(result)).(T)
	case []teamdomain.Snapshot:
		for i := range result {
			result[i] = redactSnapshot(result[i])
		}
		return any(result).(T)
	case teamruntime.ProposalResult:
		if result.Snapshot != nil {
			snapshot := redactSnapshot(*result.Snapshot)
			result.Snapshot = &snapshot
		}
		return any(result).(T)
	default:
		return value
	}
}

func (r *Runtime) readyTeamStore() (*chatstore.Store, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.startupErr != nil {
		return nil, r.startupErr
	}
	if r.teamStore == nil {
		return nil, errTeamUnavailable
	}
	return r.teamStore, nil
}

func safeTeamError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, chatstore.ErrNotFound):
		return errors.New("Team run or task not found.")
	case errors.Is(err, chatstore.ErrConflict):
		return teamruntime.ErrTeamState
	case errors.Is(err, chatstore.ErrInvalid):
		return teamruntime.ErrInput
	}
	for _, safe := range []error{teamruntime.ErrClosed, teamruntime.ErrInput, teamruntime.ErrRequest, teamruntime.ErrPlan, teamruntime.ErrTeamState, teamruntime.ErrTeamCapacity, agentruntime.ErrClosed, agentruntime.ErrAgent, agentruntime.ErrProvider, agentruntime.ErrNotInstalled, agentruntime.ErrDisabled, agentruntime.ErrWorkspace, agentruntime.ErrCapacity, agentruntime.ErrBusy, agentruntime.ErrPrompt, agentruntime.ErrModelOptions} {
		if errors.Is(err, safe) {
			return safe
		}
	}
	return errTeamUnavailable
}

func (r *Runtime) RequestTeamPlan(input teamruntime.PlanRequestInput) (teamruntime.PlanRequest, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamruntime.PlanRequest, error) {
		return s.RequestPlan(ctx, input)
	})
}
func (r *Runtime) RequestProjectPlan(input teamruntime.ProjectPlanRequestInput) (teamruntime.PlanRequest, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamruntime.PlanRequest, error) {
		return s.RequestProjectPlan(ctx, input)
	})
}

func (r *Runtime) CollectTeamPlan(id string) (teamruntime.ProposalResult, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamruntime.ProposalResult, error) {
		return s.CollectPlan(ctx, id)
	})
}
func (r *Runtime) CancelTeamPlan(id string) (teamruntime.PlanRequest, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamruntime.PlanRequest, error) {
		return s.CancelPlan(ctx, id)
	})
}
func (r *Runtime) ListTeamRuns(workspaceID string) ([]teamdomain.Run, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) ([]teamdomain.Run, error) {
		return s.ListRuns(ctx, workspaceID)
	})
}
func (r *Runtime) ListLeadTeamRuns(requests []chatstore.LeadPageRequest) ([]chatstore.LeadPage, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) ([]chatstore.LeadPage, error) {
		return s.LeadRuns(ctx, requests)
	})
}

func (r *Runtime) GetTeamRuns(ids []string) ([]teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) ([]teamdomain.Snapshot, error) {
		return s.Snapshots(ctx, ids)
	})
}

func (r *Runtime) GetTeamRun(id string) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.Snapshot(ctx, id)
	})
}
func (r *Runtime) TeamEventsBatch(ids []string, after int64) ([]teamdomain.Event, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) ([]teamdomain.Event, error) {
		return s.EventsBatch(ctx, ids, after)
	})
}

func (r *Runtime) TeamEvents(id string, after int64) ([]teamdomain.Event, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) ([]teamdomain.Event, error) {
		return s.Events(ctx, id, after)
	})
}
func (r *Runtime) DecideTeamRun(input teamdomain.RunDecision) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.Decide(ctx, input)
	})
}
func (r *Runtime) ReviseTeamPlan(input teamdomain.RevisePlan) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.RevisePlan(ctx, input)
	})
}

func (r *Runtime) SkipBlockedTeamTask(input teamdomain.SkipBlockedTask) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.SkipBlockedTask(ctx, input)
	})
}

func (r *Runtime) CancelTeamRun(input teamdomain.RunCommand) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.CancelRun(ctx, input)
	})
}
func (r *Runtime) CancelTeamTask(input teamdomain.TaskCommand) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.CancelTask(ctx, input)
	})
}
func (r *Runtime) RetryTeamTask(input teamdomain.TaskCommand) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.RetryTask(ctx, input)
	})
}
func (r *Runtime) ResumeTeamRun(id string) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.ResumeRun(ctx, id)
	})
}
func (r *Runtime) RequestTeamReport(input teamdomain.RunCommand) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.RequestReport(ctx, input)
	})
}

func (r *Runtime) CancelTeamReport(id string) (teamdomain.Snapshot, error) {
	return teamCall(r, func(ctx context.Context, s *teamruntime.Service) (teamdomain.Snapshot, error) {
		return s.CancelReport(ctx, id)
	})
}
