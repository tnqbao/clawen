package agentruntime

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/workspacehost"
)

type RemoteTargetResolver func(string) (workspacehost.Target, error)

type remoteRegistry interface {
	DiscoverRemoteProviders(context.Context, workspacehost.Target) ([]agentcli.Provider, error)
	PrepareRemote(workspacehost.Target, agentcli.RemoteRequest) (agentcli.RunFunc, error)
}

type remoteSessionStore interface {
	CreateRemoteSession(context.Context, chatstore.SessionInput, workspacehost.Target) (chatstore.Session, error)
}

var ErrRemoteUnavailable = errors.New("select and test a saved remote workspace host")

// ConfigureRemote is called once during app startup, before exposing the
// service. The resolver reloads the selected profile, never local fallbacks.
func (s *Service) ConfigureRemote(resolve RemoteTargetResolver) {
	s.lifecycle.Lock()
	defer s.lifecycle.Unlock()
	if !s.closed {
		s.remoteTarget = resolve
	}
}

func (s *Service) resolveRemote(hostID string) (workspacehost.Target, error) {
	if s.remoteTarget == nil {
		return workspacehost.Target{}, ErrRemoteUnavailable
	}
	target, err := s.remoteTarget(hostID)
	if err != nil || target.ProfileID() != hostID {
		return workspacehost.Target{}, ErrRemoteUnavailable
	}
	return target, nil
}

func (s *Service) remoteProviderRegistry() (remoteRegistry, error) {
	registry, ok := s.registry.(remoteRegistry)
	if !ok {
		return nil, ErrRemoteUnavailable
	}
	return registry, nil
}

// DiscoverRemoteProviders performs an explicit, bounded non-inference probe.
// It does not launch a model or silently consult the local PATH.
func (s *Service) DiscoverRemoteProviders(hostID string) ([]ProviderInfo, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if s.closed {
		return nil, ErrClosed
	}

	target, err := s.resolveRemote(hostID)
	if err != nil {
		return nil, err
	}
	registry, err := s.remoteProviderRegistry()
	if err != nil {
		return nil, err
	}
	ctx, cancel := operationContext()
	defer cancel()
	providers, err := registry.DiscoverRemoteProviders(ctx, target)
	if err != nil {
		return nil, ErrRemoteUnavailable
	}
	result := make([]ProviderInfo, 0, len(providers))
	for _, p := range providers {
		result = append(result, ProviderInfo{ID: string(p.ID), Name: p.Name, Installed: p.Installed, Enabled: p.Enabled, AuthStatus: p.AuthStatus})
	}
	return result, nil
}

func (s *Service) CreateRemoteSession(input chatstore.SessionInput, hostID string) (chatstore.Session, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()
	if s.closed {
		return chatstore.Session{}, ErrClosed
	}
	if input.WorkingDir != "" || input.WorkspaceID != "" {
		return chatstore.Session{}, ErrRemoteUnavailable
	}
	if input.Model != "" || input.Effort != "" {
		return chatstore.Session{}, ErrModelOptions
	}
	if len(input.Title) > maxTitleBytes || !utf8.ValidString(input.Title) {
		return chatstore.Session{}, ErrTitle
	}

	target, err := s.resolveRemote(hostID)
	if err != nil {
		return chatstore.Session{}, err
	}
	registry, err := s.remoteProviderRegistry()
	if err != nil {
		return chatstore.Session{}, err
	}
	store, ok := s.store.(remoteSessionStore)
	if !ok {
		return chatstore.Session{}, ErrRemoteUnavailable
	}

	ctx, cancel := operationContext()
	defer cancel()
	agent, err := s.store.GetAgent(ctx, input.AgentID)
	switch {
	case errors.Is(err, chatstore.ErrNotFound):
		return chatstore.Session{}, ErrAgent
	case err != nil:
		return chatstore.Session{}, ErrStorage
	}
	if input.Provider == "" {
		input.Provider = agent.Provider
	}
	providers, err := registry.DiscoverRemoteProviders(ctx, target)
	if err != nil {
		return chatstore.Session{}, ErrRemoteUnavailable
	}
	if err := availableRemoteProvider(input.Provider, providers); err != nil {
		return chatstore.Session{}, err
	}

	input.Title = strings.TrimSpace(input.Title)
	session, err := store.CreateRemoteSession(ctx, input, target)
	if err != nil {
		return chatstore.Session{}, ErrStorage
	}
	return session, nil
}

func availableRemoteProvider(id string, providers []agentcli.Provider) error {
	for _, p := range providers {
		if string(p.ID) != id {
			continue
		}
		switch {
		case !p.Enabled:
			return ErrDisabled
		case !p.Installed:
			return ErrNotInstalled
		default:
			return nil
		}
	}
	return ErrProvider
}

func (s *Service) prepareRemoteRun(session chatstore.Session, request agentcli.Request) (agentcli.RunFunc, error) {
	if session.RemoteResumeBlocked {
		return nil, chatstore.ErrRemoteResumeBlocked
	}

	target, err := s.resolveRemote(session.HostID)
	if err != nil {
		return nil, err
	}
	if target.Scope() != session.HostScope || target.ProjectPath() != session.WorkingDir {
		return nil, workspacehost.ErrResumeScope
	}
	registry, err := s.remoteProviderRegistry()
	if err != nil {
		return nil, err
	}
	run, err := registry.PrepareRemote(target, agentcli.RemoteRequest{Request: request, ResumeScope: session.HostScope})
	if err != nil {
		return nil, providerPreparationError(err)
	}
	return run, nil
}
