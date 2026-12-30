package agentruntime

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

// StartTeamTurn always creates a fresh project conversation and claims a slot
// from the same admission lock as ordinary chat. The callback persists the
// team attempt's conversation and turn IDs before the provider can run.
func (s *Service) StartTeamTurn(ctx context.Context, input chatstore.SessionInput, prompt string, beforeLaunch func(chatstore.Session, chatstore.Turn) error) (chatstore.Session, chatstore.Turn, error) {
	return s.startTeamTurn(ctx, input, chatstore.CoordinatorSource{}, prompt, beforeLaunch)
}

// StartCoordinatorTurn is distinct from worker admission. It may only inherit
// the current ordinary source chat or a run's own planner for a linked report.
func (s *Service) StartCoordinatorTurn(ctx context.Context, input chatstore.SessionInput, source chatstore.CoordinatorSource, prompt string, beforeLaunch func(chatstore.Session, chatstore.Turn) error) (chatstore.Session, chatstore.Turn, error) {
	if source.SessionID == "" || beforeLaunch == nil {
		return chatstore.Session{}, chatstore.Turn{}, ErrSession
	}
	return s.startTeamTurn(ctx, input, source, prompt, beforeLaunch)
}

func (s *Service) startTeamTurn(ctx context.Context, input chatstore.SessionInput, source chatstore.CoordinatorSource, prompt string, beforeLaunch func(chatstore.Session, chatstore.Turn) error) (chatstore.Session, chatstore.Turn, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return chatstore.Session{}, chatstore.Turn{}, ErrClosed
	}
	if input.WorkspaceID == "" || input.WorkingDir != "" {
		return chatstore.Session{}, chatstore.Turn{}, ErrWorkspace
	}
	if strings.TrimSpace(prompt) == "" || len(prompt) > MaxPromptBytes || !utf8.ValidString(prompt) {
		return chatstore.Session{}, chatstore.Turn{}, ErrPrompt
	}
	if len(input.Title) > maxTitleBytes || !utf8.ValidString(input.Title) {
		return chatstore.Session{}, chatstore.Turn{}, ErrTitle
	}

	s.runsMu.Lock()
	defer s.runsMu.Unlock()

	if len(s.runs) >= MaxConcurrentRuns {
		return chatstore.Session{}, chatstore.Turn{}, ErrCapacity
	}
	if err := ctx.Err(); err != nil {
		return chatstore.Session{}, chatstore.Turn{}, err
	}

	workspace, err := s.store.GetWorkspace(ctx, input.WorkspaceID)
	if err != nil || workspace.Legacy || workspace.ProjectID == "" {
		return chatstore.Session{}, chatstore.Turn{}, ErrWorkspace
	}
	folder, err := s.sessionDirectory(ctx, input)
	if err != nil {
		return chatstore.Session{}, chatstore.Turn{}, err
	}

	agent, err := s.store.GetAgent(ctx, input.AgentID)
	if errors.Is(err, chatstore.ErrNotFound) {
		return chatstore.Session{}, chatstore.Turn{}, ErrAgent
	}
	if err != nil {
		return chatstore.Session{}, chatstore.Turn{}, ErrStorage
	}
	input, err = s.resolveTeamInput(ctx, input, agent, source)
	if err != nil {
		return chatstore.Session{}, chatstore.Turn{}, err
	}
	if _, err := s.installedProvider(input.Provider); err != nil {
		return chatstore.Session{}, chatstore.Turn{}, err
	}

	// Prepare only validates the provider; it never starts a process. This
	// avoids cluttering history when a provider is disabled or unavailable.
	if !s.allowsModelOptions(agentcli.ProviderID(input.Provider), input.Model, input.Effort) {
		return chatstore.Session{}, chatstore.Turn{}, ErrModelOptions
	}
	run, err := s.prepareRun(chatstore.Session{Provider: input.Provider, Model: input.Model, Effort: input.Effort}, agent, prompt, folder)
	if err != nil {
		return chatstore.Session{}, chatstore.Turn{}, err
	}
	input.WorkingDir = folder
	session, err := s.createTeamTranscript(ctx, input, source)
	if err != nil {
		return chatstore.Session{}, chatstore.Turn{}, err
	}

	turn, err := s.startPreparedTurn(ctx, session, prompt, run, beforeLaunch)
	return session, turn, err
}

func (s *Service) resolveTeamInput(ctx context.Context, input chatstore.SessionInput, agent chatstore.Agent, source chatstore.CoordinatorSource) (chatstore.SessionInput, error) {
	if source.SessionID == "" {
		if input.Provider != "" && input.Provider != agent.Provider {
			return chatstore.SessionInput{}, ErrProvider
		}
		input.Provider = agent.Provider
		return input, nil
	}

	selected, err := s.store.ResolveCoordinatorSource(ctx, input, source)
	switch {
	case errors.Is(err, chatstore.ErrNotFound), errors.Is(err, chatstore.ErrInvalid):
		return chatstore.SessionInput{}, ErrSession
	case err != nil:
		return chatstore.SessionInput{}, ErrStorage
	}
	input.Provider, input.Model, input.Effort = selected.Provider, selected.Model, selected.Effort
	return input, nil
}

func (s *Service) createTeamTranscript(ctx context.Context, input chatstore.SessionInput, source chatstore.CoordinatorSource) (chatstore.Session, error) {
	var session chatstore.Session
	var err error
	if source.SessionID == "" {
		session, err = s.store.CreateTeamSession(ctx, input)
	} else {
		session, err = s.store.CreateCoordinatorSession(ctx, input, source)
	}
	switch {
	case errors.Is(err, chatstore.ErrConflict):
		return chatstore.Session{}, ErrModelOptions
	case errors.Is(err, chatstore.ErrInvalid), errors.Is(err, chatstore.ErrNotFound):
		return chatstore.Session{}, ErrSession
	case err != nil:
		return chatstore.Session{}, ErrStorage
	}
	return session, nil
}

// TeamTurn retrieves the durable assistant status for the exact turn.
// A running turn has no result yet; partial streaming output stays in chat.
func (s *Service) TeamTurn(ctx context.Context, sessionID, turnID string) (chatstore.Message, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return chatstore.Message{}, ErrClosed
	}

	message, err := s.store.TeamAssistantTurn(ctx, sessionID, turnID)
	if errors.Is(err, chatstore.ErrNotFound) {
		return chatstore.Message{}, ErrSession
	}

	if err != nil {
		return chatstore.Message{}, ErrStorage
	}

	return message, nil
}

// CancelChat is the ordinary chat Stop entry point. Team attempts, plans and
// reports are stopped through their typed team command instead.
func (s *Service) CancelChat(sessionID string) error {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if s.closed {
		return ErrClosed
	}

	ctx, cancel := operationContext()
	defer cancel()
	session, err := s.store.GetSession(ctx, sessionID)
	if errors.Is(err, chatstore.ErrNotFound) {
		return ErrSession
	}
	if err != nil {
		return ErrStorage
	}
	if session.TeamManaged {
		return ErrTeamSession
	}

	s.runsMu.Lock()
	defer s.runsMu.Unlock()
	if stop, ok := s.runs[sessionID]; ok {
		stop()
	}
	return nil
}
