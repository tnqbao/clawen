package agentruntime

import (
	"errors"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

var (
	ErrModelOptions = errors.New("selected model or effort is no longer listed for this provider; choose a supported option")
	ErrModelResume  = errors.New("model and effort are fixed after a provider session starts; create a new conversation to change them")
)

type modelCatalogRegistry interface {
	ModelCapabilities(agentcli.ProviderID) agentcli.ModelCapabilities
}

func (s *Service) modelCapabilities(provider agentcli.ProviderID) agentcli.ModelCapabilities {
	if registry, ok := s.registry.(modelCatalogRegistry); ok {
		return registry.ModelCapabilities(provider)
	}
	return agentcli.DefaultModelCapabilities(provider)
}

func (s *Service) ListProviderModelCapabilities(provider string) (agentcli.ModelCapabilities, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if s.closed {
		return agentcli.ModelCapabilities{}, ErrClosed
	}

	for _, candidate := range s.registry.Providers() {
		if string(candidate.ID) == provider {
			return s.modelCapabilities(candidate.ID), nil
		}
	}
	return agentcli.ModelCapabilities{}, ErrProvider
}

func (s *Service) SetSessionModelOptions(sessionID, model, effort string) (chatstore.Session, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if s.closed {
		return chatstore.Session{}, ErrClosed
	}

	s.runsMu.Lock()
	defer s.runsMu.Unlock()
	if _, running := s.runs[sessionID]; running {
		return chatstore.Session{}, ErrBusy
	}

	ctx, cancel := operationContext()
	defer cancel()
	session, err := s.store.GetSession(ctx, sessionID)
	if errors.Is(err, chatstore.ErrNotFound) {
		return chatstore.Session{}, ErrSession
	}
	if err != nil {
		return chatstore.Session{}, ErrStorage
	}
	if session.HostID != "" {
		return chatstore.Session{}, ErrModelOptions
	}
	if session.TeamManaged {
		return chatstore.Session{}, ErrTeamSession
	}
	if session.Status == chatstore.StatusRunning {
		return chatstore.Session{}, ErrBusy
	}
	if session.Model == model && session.Effort == effort {
		return session, nil
	}
	if session.ProviderSessionID != "" {
		return chatstore.Session{}, ErrModelResume
	}
	if !s.allowsModelOptions(agentcli.ProviderID(session.Provider), model, effort) {
		return chatstore.Session{}, ErrModelOptions
	}

	updated, err := s.store.SetSessionModelOptions(ctx, sessionID, model, effort)
	switch {
	case errors.Is(err, chatstore.ErrConflict):
		return chatstore.Session{}, ErrModelResume
	case errors.Is(err, chatstore.ErrInvalid):
		return chatstore.Session{}, ErrModelOptions
	case err != nil:
		return chatstore.Session{}, ErrStorage
	default:
		return updated, nil
	}
}

func (s *Service) allowsModelOptions(provider agentcli.ProviderID, model, effort string) bool {
	if model == "" {
		return effort == ""
	}
	return s.modelCapabilities(provider).Allows(model, effort)
}
