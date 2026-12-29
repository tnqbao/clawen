package teamruntime

import (
	"context"
	"encoding/json"
	"strings"

	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

func (s *Service) RequestPlan(ctx context.Context, input PlanRequestInput) (PlanRequest, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return PlanRequest{}, ErrClosed
	}
	input.Goal = strings.TrimSpace(input.Goal)
	if err := s.validateInput(ctx, input); err != nil {
		return PlanRequest{}, err
	}

	if len(s.plans) >= maxPlanRequests && !s.evictFinishedPlan() {
		return PlanRequest{}, ErrTeamCapacity
	}
	request := PlanRequest{ID: freshKey(), PlanRequestInput: input, Status: teamdomain.Running}
	payload, err := json.Marshal(input)
	if err != nil {
		return PlanRequest{}, ErrInput
	}

	prompt := "You are the lead of a local read-only project team. Propose a bounded plan only. Return one JSON object and nothing else, version 1, with tasks [1-6]. Each task has id (local identifier), workerAgentId (one allowed worker), goal, deliverable, dependencies (array of local task IDs). No self-delegation, cycles, commands, file writes, external communication, or permission fields. The user will review the plan before any teammate starts. User request and permitted roster (JSON data):\n" + string(payload)
	session, turn, err := s.runner.StartTeamTurn(ctx, chatstore.SessionInput{AgentID: input.LeadAgentID, WorkspaceID: input.WorkspaceID, Title: "Team plan"}, prompt, nil)
	if err != nil {
		return PlanRequest{}, err
	}

	request.SessionID, request.TurnID = session.ID, turn.ID
	s.plans[request.ID] = pendingPlan{request: request}
	s.planOrder = append(s.planOrder, request.ID)
	return request, nil
}

func (s *Service) validateInput(ctx context.Context, input PlanRequestInput) error {
	if !validText(input.Goal, teamdomain.MaxGoalBytes) || input.LeadAgentID == "" || len(input.WorkerAgentIDs) == 0 || len(input.WorkerAgentIDs) > teamdomain.MaxTasks {
		return ErrInput
	}
	workspace, err := s.store.GetWorkspace(ctx, input.WorkspaceID)
	if err != nil || workspace.Legacy || workspace.ProjectID == "" {
		return ErrInput
	}
	lead, err := s.store.GetAgent(ctx, input.LeadAgentID)
	if err != nil || lead.Provider == "" {
		return ErrInput
	}

	seen := map[string]bool{input.LeadAgentID: true}
	for _, id := range input.WorkerAgentIDs {
		if id == "" || seen[id] {
			return ErrInput
		}
		worker, err := s.store.GetAgent(ctx, id)
		if err != nil || worker.Provider == "" {
			return ErrInput
		}
		seen[id] = true
	}

	return nil
}

func (s *Service) evictFinishedPlan() bool {
	for i, id := range s.planOrder {
		if s.plans[id].request.Status == teamdomain.Running {
			continue
		}
		delete(s.plans, id)
		s.planOrder = append(s.planOrder[:i], s.planOrder[i+1:]...)
		return true
	}
	return false
}

func (s *Service) CollectPlan(ctx context.Context, id string) (ProposalResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ProposalResult{}, ErrClosed
	}
	plan, ok := s.plans[id]
	if !ok {
		return ProposalResult{}, ErrRequest
	}

	if plan.runID != "" {
		snapshot, err := s.store.TeamSnapshot(ctx, plan.runID)
		if err != nil {
			return ProposalResult{}, err
		}
		return ProposalResult{Request: plan.request, Snapshot: &snapshot}, nil
	}
	if plan.request.Status != teamdomain.Running {
		return ProposalResult{Request: plan.request}, nil
	}

	message, err := s.runner.TeamTurn(ctx, plan.request.SessionID, plan.request.TurnID)
	if err != nil {
		return ProposalResult{}, err
	}
	status, terminal := terminalStatus(message.Status)
	if !terminal {
		return ProposalResult{Request: plan.request}, nil
	}
	if status != teamdomain.Completed {
		plan.request.Status, plan.request.Error = status, message.Error
		s.plans[id] = plan
		return ProposalResult{Request: plan.request}, nil
	}

	tasks, err := ParsePlan(message.Content, plan.request.LeadAgentID, plan.request.WorkerAgentIDs)
	if err != nil {
		plan.request.Status, plan.request.Error = teamdomain.Failed, ErrPlan.Error()
		s.plans[id] = plan
		return ProposalResult{Request: plan.request}, nil
	}

	snapshot, err := s.store.CreateTeamRun(ctx, teamdomain.CreateRun{LeadAgentID: plan.request.LeadAgentID, WorkspaceID: plan.request.WorkspaceID, LeadSessionID: plan.request.SessionID, Goal: plan.request.Goal, Tasks: tasks})
	if err != nil {
		return ProposalResult{}, err
	}
	plan.request.Status, plan.runID = teamdomain.Proposed, snapshot.Run.ID
	s.plans[id] = plan
	s.publishEvents(ctx, snapshot.Run.ID)
	return ProposalResult{Request: plan.request, Snapshot: &snapshot}, nil
}

func (s *Service) CancelPlan(ctx context.Context, id string) (PlanRequest, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return PlanRequest{}, ErrClosed
	}
	plan, ok := s.plans[id]
	if !ok {
		return PlanRequest{}, ErrRequest
	}
	if plan.request.Status != teamdomain.Running {
		return plan.request, nil
	}
	if err := s.runner.Cancel(plan.request.SessionID); err != nil {
		return PlanRequest{}, err
	}

	// Report cancellation only from the persisted CLI turn on CollectPlan.
	return plan.request, nil
}
