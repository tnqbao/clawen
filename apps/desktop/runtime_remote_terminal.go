package main

import (
	"errors"

	"gauas.local/clawen/internal/terminal"
	"gauas.local/clawen/internal/workspacehost"
)

var errRemoteTerminalTarget = errors.New("remote terminal host changed or is unavailable; select it again")

type RemoteTerminalTarget struct {
	ID        string             `json:"id"`
	Name      string             `json:"name"`
	Kind      workspacehost.Kind `json:"kind"`
	Directory string             `json:"directory"`
	Scope     string             `json:"scope"`
	Available bool               `json:"available"`
}

// ListRemoteTerminalTargets only reads saved host profiles and checks the
// presence of their local helpers. It never establishes a remote connection.
func (r *Runtime) ListRemoteTerminalTargets() ([]RemoteTerminalTarget, error) {
	hosts, err := r.ListWorkspaceHosts()
	if err != nil {
		return nil, err
	}

	targets := make([]RemoteTerminalTarget, 0, len(hosts))
	for _, host := range hosts {
		if host.Kind == workspacehost.Local {
			continue
		}

		item := RemoteTerminalTarget{
			ID:        host.ID,
			Name:      host.Name,
			Kind:      host.Kind,
			Directory: host.ProjectPath,
		}
		target, err := workspacehost.NewTarget(host.Profile)
		if err == nil {
			item.Scope = target.Scope()
			item.Available = host.CanTest
		}

		targets = append(targets, item)
	}

	return targets, nil
}

// OpenRemoteTerminal is a separate, user-initiated action. The caller can only
// select a saved host matching the shown scope. It cannot pass a shell, path,
// credentials or arbitrary executable. A stale or invalid profile fails closed.
func (r *Runtime) OpenRemoteTerminal(hostID, scope string, cols, rows int) (terminal.Session, error) {
	target, err := r.resolveRemoteWorkspaceTarget(hostID)
	if err != nil || scope == "" || target.Scope() != scope {
		return terminal.Session{}, errRemoteTerminalTarget
	}

	manager, err := r.terminalManager()
	if err != nil {
		return terminal.Session{}, err
	}

	session, err := manager.OpenRemoteTerminal(target, cols, rows)
	return session, safeTerminalError(err)
}
