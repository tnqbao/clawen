package main

import (
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/workspacehost"
)

func (r *Runtime) resolveRemoteWorkspaceTarget(id string) (workspacehost.Target, error) {
	profile, _, err := r.workspaceHostProbeInput(id)
	if err != nil {
		return workspacehost.Target{}, err
	}
	return workspacehost.NewTarget(profile)
}

func (r *Runtime) DiscoverRemoteProviders(hostID string) ([]agentruntime.ProviderInfo, error) {
	service, err := r.ready()
	if err != nil {
		return nil, err
	}
	return service.DiscoverRemoteProviders(hostID)
}

func (r *Runtime) CreateRemoteSession(input chatstore.SessionInput, hostID string) (chatstore.Session, error) {
	service, err := r.ready()
	if err != nil {
		return chatstore.Session{}, err
	}
	return service.CreateRemoteSession(input, hostID)
}
