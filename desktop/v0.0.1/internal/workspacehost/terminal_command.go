package workspacehost

import "errors"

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

func terminalCommandArgs(profile Profile) ([]string, error) {
	if err := validate(profile); err != nil || profile.ID == "" {
		return nil, ErrProfile
	}

	switch profile.Kind {
	case WSL:
		// --cd requires the absolute Linux directory; never use a local cwd.
		// --exec bypasses a shell parser for the distribution and directory.
		return []string{"--distribution", profile.Distribution, "--cd", profile.ProjectPath, "--exec", "/bin/sh", "-i"}, nil
	case SSH:
		if profile.User == "" {
			return nil, ErrProfile
		}

		args := sshArgs(profile, false)
		resolved := false
		for index, arg := range args {
			if arg == "-T" {
				args[index] = "-tt"
				resolved = true
				break
			}
		}
		if !resolved {
			return nil, errors.New("SSH terminal transport unavailable")
		}

		// SSH's remote command is interpreted by the account's login shell.
		// Only this fixed command and the validated, POSIX-quoted path cross
		// that boundary; no argument comes from a chat or terminal prompt.
		return append(args, "-e", "none", "-o", "ServerAliveInterval=15",
			"-o", "ServerAliveCountMax=2", "--", profile.Host,
			"cd "+shellQuote(profile.ProjectPath)+" && exec /bin/sh -i"), nil
	default:
		return nil, ErrProfile
	}
}
