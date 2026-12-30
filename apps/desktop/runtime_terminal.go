package main

import (
	"errors"
	"os"

	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/terminal"
)

const terminalEventTopic = "clawen:terminal"

var (
	errTerminalWorkspace = errors.New("choose the terminal workspace using the directory picker")
	errTerminalHome      = errors.New("could not find a valid home directory")
)

// TerminalStartDirectory resolves the current registered workspace, or the
// operating system's home folder for a personal chat. No process starts here.
func (r *Runtime) TerminalStartDirectory(workspaceID string) (string, error) {
	if workspaceID == "" {
		return terminalHome()
	}

	service, err := r.ready()
	if err != nil {
		return "", err
	}

	workspace, err := service.GetWorkspace(workspaceID)
	if err != nil {
		return "", errTerminalWorkspace
	}

	path, err := agentruntime.Workspace(workspace.Path)
	if err != nil || path != workspace.Path {
		return "", errTerminalWorkspace
	}

	return path, nil
}

func terminalHome() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", errTerminalHome
	}

	path, err := agentruntime.Workspace(home)
	if err != nil {
		return "", errTerminalHome
	}

	return path, nil
}

// OpenContextTerminal starts a shell only after an explicit terminal action.
// Resolve the ID on the Go side rather than accepting an unchecked web path.
func (r *Runtime) OpenContextTerminal(workspaceID string, cols, rows int) (terminal.Session, error) {
	manager, err := r.terminalManager()
	if err != nil {
		return terminal.Session{}, err
	}

	directory, err := r.TerminalStartDirectory(workspaceID)
	if err != nil {
		return terminal.Session{}, err
	}

	session, err := manager.OpenTerminal(directory, cols, rows)
	return session, safeTerminalError(err)
}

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
