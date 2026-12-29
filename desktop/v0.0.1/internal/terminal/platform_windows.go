//go:build windows

package terminal

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"

	pty "github.com/aymanbagabas/go-pty"
)

func defaultShell() (shellSpec, error) {
	// A developer terminal should support familiar Unix commands when the
	// user has already installed Git for Windows. Avoid WSL or cmd aliases.
	if shell, ok := installedGitBash(); ok {
		return shell, nil
	}

	programFiles := os.Getenv("ProgramFiles")
	if filepath.IsAbs(programFiles) {
		path := filepath.Join(programFiles, "PowerShell", "7", "pwsh.exe")
		if isShellExecutable(path) {
			return powerShell(path, "PowerShell"), nil
		}
	}

	// Accept an installed PowerShell on PATH, never one found relative to
	// a workspace or through an empty/current-directory PATH entry.
	if path, err := exec.LookPath("pwsh.exe"); err == nil && isShellExecutable(path) {
		return powerShell(path, "PowerShell"), nil
	}

	root := os.Getenv("SystemRoot")
	if !filepath.IsAbs(root) {
		return shellSpec{}, errors.New("Windows system directory not found")
	}

	system := filepath.Join(root, "System32")
	path := filepath.Join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
	if isShellExecutable(path) {
		return powerShell(path, "Windows PowerShell"), nil
	}

	path = filepath.Join(system, "cmd.exe")
	if isShellExecutable(path) {
		return shellSpec{path: path, args: []string{"/D"}, name: "Command Prompt"}, nil
	}

	return shellSpec{}, errors.New("Windows command shell not found")
}

func installedGitBash() (shellSpec, bool) {
	locations := []string{
		os.Getenv("ProgramFiles"),
		os.Getenv("ProgramFiles(x86)"),
		filepath.Join(os.Getenv("LocalAppData"), "Programs"),
	}

	for _, root := range locations {
		if !filepath.IsAbs(root) {
			continue
		}

		git := filepath.Join(root, "Git")
		path := filepath.Join(git, "bin", "bash.exe")
		ls := filepath.Join(git, "usr", "bin", "ls.exe")
		if isShellExecutable(path) && isShellExecutable(ls) {
			return shellSpec{path: path, args: []string{"--noprofile", "--norc", "-i"}, name: "Git Bash"}, true
		}
	}

	return shellSpec{}, false
}

func powerShell(path, name string) shellSpec {
	return shellSpec{path: path, args: []string{"-NoLogo", "-NoProfile"}, name: name}
}

func isShellExecutable(path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}

	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

func releaseSlave(_ pty.Pty) {}

func terminateShell(_ pty.Pty, process *os.Process) {
	if process != nil {
		_ = process.Kill()
	}
}

func cleanupShellJobs(_ int) {}
