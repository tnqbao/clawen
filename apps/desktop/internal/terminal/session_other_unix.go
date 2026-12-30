//go:build !linux && (darwin || freebsd || netbsd || openbsd || dragonfly || solaris)

package terminal

// Other Unix platforms rely on SIGHUP and foreground process-group cleanup.
func stopSessionJobs(_ int) {}
