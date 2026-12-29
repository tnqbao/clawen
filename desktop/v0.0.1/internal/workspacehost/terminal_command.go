package workspacehost

import (
	"errors"
	"slices"
)

// TerminalCommand is a resolved transport invocation, never user-supplied
// shell text. Only an explicit terminal bridge action executes it.
type TerminalCommand struct {
	Executable string
	Args       []string
	Directory  string
	Name       string
}

// TerminalCommand resolves the helper for this validated, immutable target.
// It does not connect, authenticate, or launch a process.
func (t Target) TerminalCommand() (TerminalCommand, error) {
	return t.terminalCommand(findExecutable)
}

func (t Target) terminalCommand(find executableFinder) (TerminalCommand, error) {
	current, err := NewTarget(t.profile)
	if err != nil || current.Scope() != t.Scope() {
		return TerminalCommand{}, ErrProfile
	}

	exe, err := find(t.profile.Kind)
	if err != nil {
		return TerminalCommand{}, err
	}

	args, err := terminalCommandArgs(t.profile)
	if err != nil {
		return TerminalCommand{}, err
	}

	name := "SSH"
	if t.profile.Kind == WSL {
		name = "WSL"
	}

	return TerminalCommand{
		Executable: exe,
		Args:       args,
		Directory:  t.profile.ProjectPath,
		Name:       name,
	}, nil
}

const terminalScript = remoteWorkspaceGuard + "\nexec /bin/sh -i"

func terminalCommandArgs(profile Profile) ([]string, error) {
	if _, err := NewTarget(profile); err != nil {
		return nil, ErrProfile
	}
	args := remoteCommandArgs(profile, terminalScript, nil, false)
	if profile.Kind == WSL {
		return args, nil
	}
	tty := slices.Index(args, "-T")
	separator := slices.Index(args, "--")
	if tty < 0 || separator < 0 || tty >= separator {
		return nil, errors.New("SSH terminal transport unavailable")
	}
	args[tty] = "-tt"
	return slices.Insert(args, separator, "-e", "none"), nil
}
