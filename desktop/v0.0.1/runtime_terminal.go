package main

import (
	"errors"

	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/terminal"
)

const terminalEventTopic = "clawen:terminal"

var errTerminalWorkspace = errors.New("choose the terminal workspace using the directory picker")

// OpenTerminal starts a user-initiated local shell, not an agent command.
// A workspace must have come from the native directory picker this app run.
func (r *Runtime) OpenTerminal(cwd string, cols, rows int) (terminal.Session, error) {
	workspace, err := agentruntime.Workspace(cwd)
	if err != nil {
		return terminal.Session{}, err
	}

	r.mu.RLock()
	manager := r.terminals
	_, picked := r.pickedWorkspaces[workspace]
	r.mu.RUnlock()

	if manager == nil {
		return terminal.Session{}, errRuntimeUnavailable
	}

	if !picked {
		return terminal.Session{}, errTerminalWorkspace
	}

	session, err := manager.OpenTerminal(workspace, cols, rows)
	return session, safeTerminalError(err)
}

func (r *Runtime) terminalManager() (*terminal.Manager, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	if r.terminals == nil {
		return nil, errRuntimeUnavailable
	}

	return r.terminals, nil
}

func (r *Runtime) WriteTerminal(id, data string) error {
	manager, err := r.terminalManager()
	if err != nil {
		return err
	}

	return safeTerminalError(manager.WriteTerminal(id, data))
}

func (r *Runtime) ResizeTerminal(id string, cols, rows int) error {
	manager, err := r.terminalManager()
	if err != nil {
		return err
	}

	return safeTerminalError(manager.ResizeTerminal(id, cols, rows))
}

func (r *Runtime) CloseTerminal(id string) error {
	manager, err := r.terminalManager()
	if err != nil {
		return err
	}

	return safeTerminalError(manager.CloseTerminal(id))
}

// Only known stable diagnostics cross the WebView boundary. Operating system
// errors may include environment-specific paths or command configuration.
func safeTerminalError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, terminal.ErrUnavailable):
		return terminal.ErrUnavailable
	case errors.Is(err, terminal.ErrUnknownSession):
		return terminal.ErrUnknownSession
	case errors.Is(err, terminal.ErrTooManySessions):
		return terminal.ErrTooManySessions
	case errors.Is(err, terminal.ErrInputBusy):
		return terminal.ErrInputBusy
	default:
		return errors.New("could not perform the terminal operation")
	}
}
