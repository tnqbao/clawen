package main

import (
	"context"

	"gauas.local/clawen/internal/workspacehost"
)

func (r *Runtime) workspaceHosts() (*workspacehost.Store, error) {
	if r.data == nil {
		return nil, errRuntimeUnavailable
	}
	return workspacehost.Open(r.data.WorkspaceHostsPath())
}

func (r *Runtime) ListWorkspaceHosts() ([]workspacehost.Host, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	store, err := r.workspaceHosts()
	if err != nil {
		return nil, err
	}
	return store.List(), nil
}

// SaveWorkspaceHost does not discover, connect to, or execute on a host.
func (r *Runtime) SaveWorkspaceHost(input workspacehost.Profile) (workspacehost.Host, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	store, err := r.workspaceHosts()
	if err != nil {
		return workspacehost.Host{}, err
	}
	return store.Save(input)
}

func (r *Runtime) DeleteWorkspaceHost(id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	store, err := r.workspaceHosts()
	if err != nil {
		return err
	}
	return store.Delete(id)
}

// DiscoverWorkspaceWSL only lists installed local distributions after an
// explicit Settings action. It does not launch a remote provider.
func (r *Runtime) DiscoverWorkspaceWSL() (workspacehost.Discovery, error) {
	r.mu.RLock()
	ctx, data := r.ctx, r.data
	r.mu.RUnlock()
	if data == nil {
		return workspacehost.Discovery{}, errRuntimeUnavailable
	}
	if ctx == nil {
		ctx = context.Background()
	}
	return workspacehost.DiscoverWSL(ctx), nil
}

// TestWorkspaceHost checks the directory of a saved profile after an explicit
// user action. Remote profiles are not accepted as runtime workspace IDs.
func (r *Runtime) TestWorkspaceHost(id string) (workspacehost.ProbeResult, error) {
	profile, ctx, err := r.workspaceHostProbeInput(id)
	if err != nil {
		return workspacehost.ProbeResult{}, err
	}
	return workspacehost.Probe(ctx, profile)
}

func (r *Runtime) workspaceHostProbeInput(id string) (workspacehost.Profile, context.Context, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	store, err := r.workspaceHosts()
	if err != nil {
		return workspacehost.Profile{}, nil, err
	}
	profile, err := store.Get(id)
	ctx := r.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	return profile, ctx, err
}
