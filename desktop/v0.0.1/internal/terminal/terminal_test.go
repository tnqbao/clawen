package terminal

import (
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

type recorder struct {
	mu     sync.Mutex
	output map[string]string
	exits  map[string]int
	notify chan struct{}
}

func newRecorder() *recorder {
	return &recorder{output: map[string]string{}, exits: map[string]int{}, notify: make(chan struct{}, 1)}
}

func (r *recorder) emit(event Event) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if event.Kind == "output" {
		data, err := base64.StdEncoding.DecodeString(event.Data)
		if err != nil {
			panic(err)
		}

		r.output[event.ID] += string(data)
	}

	if event.Kind == "exit" {
		r.exits[event.ID] = *event.ExitCode
	}

	select {
	case r.notify <- struct{}{}:
	default:
	}
}

func (r *recorder) wait(t *testing.T, condition func() bool) {
	t.Helper()

	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()

	for {
		r.mu.Lock()
		ready := condition()
		r.mu.Unlock()

		if ready {
			return
		}

		select {
		case <-r.notify:
		case <-timer.C:
			t.Fatal("timed out waiting for terminal event")
		}
	}
}

func openTestShell(t *testing.T, manager *Manager) Session {
	t.Helper()

	session, err := manager.OpenTerminal(t.TempDir(), 80, 24)
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() {
		if err := manager.CloseTerminal(session.ID); err != nil {
			t.Error(err)
		}
	})

	return session
}

func testManager(t *testing.T, events *recorder) *Manager {
	t.Helper()

	if runtime.GOOS != "linux" {
		t.Skip("PTY native lifecycle tested on Linux")
	}

	manager := NewManager(events.emit)

	t.Cleanup(func() {
		if err := manager.Shutdown(); err != nil {
			t.Error(err)
		}
	})

	return manager
}

func writeTestInput(t *testing.T, manager *Manager, id, data string) {
	t.Helper()

	if err := manager.WriteTerminal(id, data); err != nil {
		t.Fatal(err)
	}
}

func TestInteractiveTerminal(t *testing.T) {
	events := newRecorder()
	manager := testManager(t, events)
	session := openTestShell(t, manager)
	if session.Shell != "Bash" && session.Shell != "sh" {
		t.Fatalf("unexpected shell name: %q", session.Shell)
	}

	writeTestInput(t, manager, session.ID, "printf 'TERM_%s\\n' READY; pwd\n")
	events.wait(t, func() bool {
		output := events.output[session.ID]
		return strings.Contains(output, "TERM_READY") && strings.Contains(output, session.CWD)
	})

	writeTestInput(t, manager, session.ID, "printf '\\033[32mCOLOR_%s\\033[0m\\n' READY\n")
	events.wait(t, func() bool {
		return strings.Contains(events.output[session.ID], "\x1b[32mCOLOR_READY\x1b[0m")
	})

	if err := manager.ResizeTerminal(session.ID, 103, 37); err != nil {
		t.Fatal(err)
	}

	writeTestInput(t, manager, session.ID, "stty size\n")
	events.wait(t, func() bool {
		return strings.Contains(events.output[session.ID], "37 103")
	})

	writeTestInput(t, manager, session.ID, "printf 'UTF8_%s\\n' 'mèo'; exit 7\n")
	events.wait(t, func() bool {
		_, done := events.exits[session.ID]
		return done
	})

	events.mu.Lock()
	defer events.mu.Unlock()

	if got := events.exits[session.ID]; got != 7 {
		t.Fatalf("exit = %d, want 7", got)
	}

	if !strings.Contains(events.output[session.ID], "UTF8_mèo") {
		t.Fatal("UTF-8 output was not preserved")
	}
}

func TestCloseInterruptsRunningShell(t *testing.T) {
	events := newRecorder()
	manager := testManager(t, events)
	session := openTestShell(t, manager)
	running, err := manager.session(session.ID)
	if err != nil {
		t.Fatal(err)
	}

	writeTestInput(t, manager, session.ID, "printf 'BUSY_%s\\n' START; sleep 60\n")
	events.wait(t, func() bool {
		return strings.Contains(events.output[session.ID], "BUSY_START")
	})

	if err := manager.CloseTerminal(session.ID); err != nil {
		t.Fatal(err)
	}

	select {
	case <-running.done:
	default:
		t.Fatal("PTY goroutines did not finish")
	}

	if !running.exited.Load() {
		t.Fatal("shell was not reaped")
	}

	if _, err := manager.session(session.ID); !errors.Is(err, ErrUnknownSession) {
		t.Fatalf("closed session remains registered: %v", err)
	}
}

func TestManagerLimitsAndShutdown(t *testing.T) {
	events := newRecorder()
	manager := testManager(t, events)

	var sessions []Session
	for range maxSessions {
		sessions = append(sessions, openTestShell(t, manager))
	}

	if _, err := manager.OpenTerminal(t.TempDir(), 80, 24); !errors.Is(err, ErrTooManySessions) {
		t.Fatalf("session limit = %v", err)
	}

	if err := manager.WriteTerminal(sessions[0].ID, strings.Repeat("x", inputLimit+1)); err == nil {
		t.Fatal("oversized input accepted")
	}

	if err := manager.ResizeTerminal(sessions[0].ID, 0, 24); err == nil {
		t.Fatal("invalid resize accepted")
	}

	var group sync.WaitGroup
	group.Add(2)

	for range 2 {
		go func() {
			defer group.Done()

			if err := manager.Shutdown(); err != nil {
				t.Error(err)
			}
		}()
	}

	group.Wait()

	if _, err := manager.OpenTerminal(t.TempDir(), 80, 24); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("opening after shutdown = %v", err)
	}

	events.mu.Lock()
	defer events.mu.Unlock()

	if len(events.exits) != maxSessions {
		t.Fatalf("exit count = %d, want %d", len(events.exits), maxSessions)
	}
}

func TestValidateWorkspaceAndDimensions(t *testing.T) {
	manager := NewManager(nil)
	root := t.TempDir()
	file := filepath.Join(root, "file.txt")

	if err := os.WriteFile(file, nil, 0600); err != nil {
		t.Fatal(err)
	}

	for _, cwd := range []string{"", ".", "relative", root + "\x00", file, filepath.Join(root, "missing"), "//server/share"} {
		if _, err := manager.OpenTerminal(cwd, 80, 24); err == nil {
			t.Errorf("invalid workspace %q accepted", cwd)
		}
	}

	if _, err := manager.OpenTerminal(root, 501, 24); err == nil {
		t.Fatal("invalid initial dimensions accepted")
	}

	if err := manager.WriteTerminal("unknown", "test"); !errors.Is(err, ErrUnknownSession) {
		t.Fatalf("unknown write = %v", err)
	}

	if err := manager.CloseTerminal("unknown"); err != nil {
		t.Fatalf("idempotent close = %v", err)
	}
}

func TestBackgroundJobCleanup(t *testing.T) {
	events := newRecorder()
	manager := testManager(t, events)
	session := openTestShell(t, manager)

	writeTestInput(t, manager, session.ID, "sleep 60 & printf 'JOB_%s\\n' $!\n")
	marker := regexp.MustCompile("JOB_([0-9]+)")
	events.wait(t, func() bool {
		return marker.MatchString(events.output[session.ID])
	})

	events.mu.Lock()
	job := marker.FindStringSubmatch(events.output[session.ID])[1]
	events.mu.Unlock()

	writeTestInput(t, manager, session.ID, "exit 0\n")
	events.wait(t, func() bool {
		_, done := events.exits[session.ID]
		return done
	})

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		stat, err := os.ReadFile(filepath.Join("/proc", job, "stat"))
		if errors.Is(err, os.ErrNotExist) {
			return
		}

		// A terminated orphan may briefly await reaping by the init process.
		end := strings.LastIndexByte(string(stat), ')')
		if err == nil && end >= 0 && len(stat) > end+2 && stat[end+2] == 'Z' {
			return
		}

		time.Sleep(20 * time.Millisecond)
	}

	t.Fatal("background job survived terminal exit")
}
