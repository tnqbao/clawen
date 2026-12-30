//go:build linux

package terminal

import (
	"os"
	"strconv"

	"golang.org/x/sys/unix"
)

// An interactive shell can put background jobs in separate process groups.
// Stop only processes that still belong to this terminal's unique session.
// A pidfd prevents sending a signal to a reused PID.
func stopSessionJobs(sessionID int) {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return
	}

	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil || pid <= 0 || pid == sessionID {
			continue
		}

		stopSessionJob(pid, sessionID)
	}
}

func stopSessionJob(pid, sessionID int) {
	actual, err := unix.Getsid(pid)
	if err != nil || actual != sessionID {
		return
	}

	fd, err := unix.PidfdOpen(pid, 0)
	if err != nil {
		return
	}

	defer unix.Close(fd)

	// Recheck after acquiring the stable process handle.
	actual, err = unix.Getsid(pid)
	if err == nil && actual == sessionID {
		_ = unix.PidfdSendSignal(fd, unix.SIGKILL, nil, 0)
	}
}
