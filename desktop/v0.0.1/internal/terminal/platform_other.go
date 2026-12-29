//go:build !linux && !darwin && !freebsd && !netbsd && !openbsd && !dragonfly && !solaris && !windows

package terminal

import (
	"os"

	pty "github.com/aymanbagabas/go-pty"
)

func defaultShell() (shellSpec, error) {
	return shellSpec{}, pty.ErrUnsupported
}

func releaseSlave(_ pty.Pty) {}

func terminateShell(_ pty.Pty, process *os.Process) {
	if process != nil {
		_ = process.Kill()
	}
}

func cleanupShellJobs(_ int) {}
