package teamruntime

import (
	"context"

	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

func (s *Service) ListRuns(ctx context.Context, workspaceID string) ([]teamdomain.Run, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	return s.store.ListTeamRuns(ctx, workspaceID)
}

func (s *Service) LeadRuns(ctx context.Context, requests []chatstore.LeadPageRequest) ([]chatstore.LeadPage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	return s.store.ListLeadTeamRuns(ctx, requests)
}

func (s *Service) Snapshots(ctx context.Context, ids []string) ([]teamdomain.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	return s.store.TeamSnapshots(ctx, ids)
}

func (s *Service) EventsBatch(ctx context.Context, ids []string, after int64) ([]teamdomain.Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	return s.store.TeamEventsBatch(ctx, ids, after)
}

func (s *Service) Snapshot(ctx context.Context, id string) (teamdomain.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return teamdomain.Snapshot{}, ErrClosed
	}
	return s.store.TeamSnapshot(ctx, id)
}

func (s *Service) Events(ctx context.Context, id string, after int64) ([]teamdomain.Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	return s.store.TeamEvents(ctx, id, after)
}

func (s *Service) Decide(ctx context.Context, decision teamdomain.RunDecision) (teamdomain.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return teamdomain.Snapshot{}, ErrClosed
	}
	if decision.Approve && !s.canActivate(decision.RunID) {
		return teamdomain.Snapshot{}, ErrTeamCapacity
	}
	before, err := s.store.TeamSnapshot(ctx, decision.RunID)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	if _, exists := s.sequences[decision.RunID]; !exists {
		s.sequences[decision.RunID] = before.LastSequence
	}

	snapshot, err := s.store.DecideTeamRun(ctx, decision)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	if decision.Approve && before.Run.Status == teamdomain.Proposed && hasQueued(snapshot.Tasks) {
		s.activate(snapshot.Run.ID)
	}
	s.publishEvents(ctx, snapshot.Run.ID)
	return snapshot, nil
}

// Revision only changes an awaiting-approval draft; it never activates a run.
func (s *Service) RevisePlan(ctx context.Context, input teamdomain.RevisePlan) (teamdomain.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return teamdomain.Snapshot{}, ErrClosed
	}
	if err := s.seedSequence(ctx, input.RunID); err != nil {
		return teamdomain.Snapshot{}, err
	}
	snapshot, err := s.store.ReviseTeamPlan(ctx, input)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	s.publishEvents(ctx, snapshot.Run.ID)
	return snapshot, nil
}

// Skip preserves unsatisfied dependencies and never activates an inactive run.
func (s *Service) SkipBlockedTask(ctx context.Context, input teamdomain.SkipBlockedTask) (teamdomain.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return teamdomain.Snapshot{}, ErrClosed
	}
	runID, err := s.store.TeamTaskRunID(ctx, input.TaskID)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	if err = s.seedSequence(ctx, runID); err != nil {
		return teamdomain.Snapshot{}, err
	}
	snapshot, err := s.store.SkipBlockedTeamTask(ctx, input)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	s.publishEvents(ctx, snapshot.Run.ID)
	s.signal()
	return snapshot, nil
}

func (s *Service) ResumeRun(ctx context.Context, id string) (teamdomain.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return teamdomain.Snapshot{}, ErrClosed
	}
	if !s.canActivate(id) {
		return teamdomain.Snapshot{}, ErrTeamCapacity
	}
	snapshot, err := s.store.TeamSnapshot(ctx, id)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	if !hasQueued(snapshot.Tasks) {
		return teamdomain.Snapshot{}, ErrTeamState
	}
	if snapshot.Run.Status != teamdomain.Queued && snapshot.Run.Status != teamdomain.Running {
		return teamdomain.Snapshot{}, ErrTeamState
	}

	s.sequences[id] = snapshot.LastSequence
	s.activate(id)
	return snapshot, nil
}

func (s *Service) canActivate(id string) bool {
	for _, active := range s.active {
		if active == id {
			return true
		}
	}
	return len(s.active) < maxActiveRuns
}

func (s *Service) activate(id string) {
	for _, active := range s.active {
		if active == id {
			return
		}
	}
	s.active = append(s.active, id)
	s.signal()
}

func (s *Service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func (s *Service) seedSequence(ctx context.Context, id string) error {
	if _, exists := s.sequences[id]; exists {
		return nil
	}
	sequence, err := s.store.TeamLastSequence(ctx, id)
	if err != nil {
		return err
	}
	s.sequences[id] = sequence
	return nil
}

func (s *Service) publishEvents(ctx context.Context, id string) {
	events, err := s.store.TeamEvents(ctx, id, s.sequences[id])
	if err != nil {
		return
	}
	for _, event := range events {
		if event.Sequence <= s.sequences[id] {
			continue
		}
		s.sequences[id] = event.Sequence
		if s.publish != nil {
			s.publish(event)
		}
	}
}

// Retry/Cancel are explicit operations. State is committed before a provider
// is stopped; stale terminal callbacks cannot turn cancelled work successful.
func (s *Service) RetryTask(ctx context.Context, command teamdomain.TaskCommand) (teamdomain.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return teamdomain.Snapshot{}, ErrClosed
	}
	runID, err := s.store.TeamTaskRunID(ctx, command.TaskID)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	if !s.canActivate(runID) {
		return teamdomain.Snapshot{}, ErrTeamCapacity
	}
	if err := s.seedSequence(ctx, runID); err != nil {
		return teamdomain.Snapshot{}, err
	}
	replayed, err := s.store.TeamCommandExists(ctx, command.Key)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	snapshot, err := s.store.RetryTeamTask(ctx, command)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	if !replayed {
		s.activate(snapshot.Run.ID)
	}
	s.publishEvents(ctx, snapshot.Run.ID)
	return snapshot, nil
}

func (s *Service) CancelTask(ctx context.Context, command teamdomain.TaskCommand) (teamdomain.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return teamdomain.Snapshot{}, ErrClosed
	}
	runID, err := s.store.TeamTaskRunID(ctx, command.TaskID)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	if err := s.seedSequence(ctx, runID); err != nil {
		return teamdomain.Snapshot{}, err
	}
	snapshot, err := s.store.CancelTeamTask(ctx, command)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	s.cancelCommitted(snapshot, command.TaskID)
	s.publishEvents(ctx, snapshot.Run.ID)
	s.signal()
	return snapshot, nil
}

func (s *Service) CancelRun(ctx context.Context, command teamdomain.RunCommand) (teamdomain.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return teamdomain.Snapshot{}, ErrClosed
	}
	return s.cancelRunLocked(ctx, command)
}

func (s *Service) cancelRunLocked(ctx context.Context, command teamdomain.RunCommand) (teamdomain.Snapshot, error) {
	if err := s.seedSequence(ctx, command.RunID); err != nil {
		return teamdomain.Snapshot{}, err
	}
	snapshot, err := s.store.CancelTeamRun(ctx, command)
	if err != nil {
		return teamdomain.Snapshot{}, err
	}
	s.cancelCommitted(snapshot, "")
	s.publishEvents(ctx, snapshot.Run.ID)
	s.signal()
	return snapshot, nil
}

// Only cancel the exact attempts made terminal by the committed command.
// Delayed replay of an older cancel key must not stop a newer retry attempt.
func (s *Service) cancelCommitted(snapshot teamdomain.Snapshot, taskID string) {
	for _, attempt := range snapshot.Attempts {
		if attempt.Status != teamdomain.Cancelled || taskID != "" && attempt.TaskID != taskID {
			continue
		}
		live, ok := s.live[attempt.ID]
		if ok && live.attempt.SessionID == attempt.SessionID {
			_ = s.runner.Cancel(attempt.SessionID)
		}
	}
}

// WithCommittedEvents serializes explicit reviewed-edit mutations with team
// cancellation and scheduling. The bounded callback must not call methods on
// this Service; it may update the shared Store and perform the approved edit.
func (s *Service) WithCommittedEvents(ctx context.Context, runID string, change func() error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ErrClosed
	}
	if err := s.seedSequence(ctx, runID); err != nil {
		return err
	}
	err := change()
	s.publishEvents(ctx, runID)
	s.signal()
	return err
}
