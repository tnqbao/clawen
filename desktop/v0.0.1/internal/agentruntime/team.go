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
	if input.Provider != "" && input.Provider != agent.Provider {
		return chatstore.Session{}, chatstore.Turn{}, ErrProvider
	}
	input.Provider = agent.Provider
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
	session, err := s.store.CreateTeamSession(ctx, input)
	if err != nil {
		return chatstore.Session{}, chatstore.Turn{}, ErrStorage
	}

	turn, err := s.startPreparedTurn(ctx, session, prompt, run, beforeLaunch)
	return session, turn, err
}

// TeamTurn returns only the exact durable assistant message. No synthetic
// completion is inferred from an animation or from a temporary absence of IO.
func (s *Service) TeamTurn(ctx context.Context, sessionID, turnID string) (chatstore.Message, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return chatstore.Message{}, ErrClosed
	}
	messages, err := s.store.ListMessages(ctx, sessionID)
	if err != nil {
		return chatstore.Message{}, ErrStorage
	}
	for _, message := range messages {
		if message.Role == chatstore.RoleAssistant && message.TurnID == turnID {
			return message, nil
		}
	}
	return chatstore.Message{}, ErrSession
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
