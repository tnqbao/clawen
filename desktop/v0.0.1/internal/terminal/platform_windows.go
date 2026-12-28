//go:build windows

package terminal

import (
	"errors"
	"os"
	"path/filepath"

	pty "github.com/aymanbagabas/go-pty"
)

func defaultShell() (string, []string, error) {
	root := os.Getenv("SystemRoot")
	if !filepath.IsAbs(root) {
		return "", nil, errors.New("Windows system directory not found")
	}

	shell := filepath.Join(root, "System32", "cmd.exe")
	info, err := os.Stat(shell)
	if err != nil || !info.Mode().IsRegular() {
		return "", nil, errors.New("Windows command shell not found")
	}

	return shell, []string{"/D"}, nil
}

func releaseSlave(_ pty.Pty) {}

func terminateShell(_ pty.Pty, process *os.Process) {
	if process != nil {
		_ = process.Kill()
	}
}

func cleanupShellJobs(_ int) {}
