//go:build linux || darwin || freebsd || netbsd || openbsd || dragonfly || solaris

package terminal

import (
	"errors"
	"os"

	pty "github.com/aymanbagabas/go-pty"
	"golang.org/x/sys/unix"
)

func defaultShell() (shellSpec, error) {
	if info, err := os.Stat("/bin/bash"); err == nil && info.Mode().IsRegular() {
		return shellSpec{path: "/bin/bash", args: []string{"--noprofile", "--norc", "-i"}, name: "Bash"}, nil
	}

	if info, err := os.Stat("/bin/sh"); err == nil && info.Mode().IsRegular() {
		return shellSpec{path: "/bin/sh", args: []string{"-i"}, name: "sh"}, nil
	}

	return shellSpec{}, errors.New("local shell not found")
}

func releaseSlave(device pty.Pty) {
	if unixPTY, ok := device.(pty.UnixPty); ok {
		_ = unixPTY.Slave().Close()
	}
}

func terminateShell(device pty.Pty, process *os.Process) {
	if process == nil {
		return
	}

	// The shell starts in a new session with a controlling PTY. Stop its
	// foreground process group as well as the shell's own process group.
	if unixPTY, ok := device.(pty.UnixPty); ok {
		_ = unixPTY.Control(func(fd uintptr) {
			group, err := unix.IoctlGetInt(int(fd), unix.TIOCGPGRP)
			if err == nil && group > 0 {
				_ = unix.Kill(-group, unix.SIGKILL)
			}
		})
	}

	// Give shells on platforms without pidfd a chance to signal their jobs.
	_ = process.Signal(unix.SIGHUP)
	stopSessionJobs(process.Pid)

	_ = unix.Kill(-process.Pid, unix.SIGKILL)
	_ = process.Kill()
}

func cleanupShellJobs(sessionID int) {
	stopSessionJobs(sessionID)
}
