// Package terminal owns user-initiated interactive shell sessions.
// It neither starts agents nor persists terminal IO.
package terminal

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"gauas.local/clawen/internal/workspacehost"

	pty "github.com/aymanbagabas/go-pty"
)

const (
	maxSessions     = 4
	minDimension    = 2
	maxDimension    = 500
	inputLimit      = 64 * 1024
	inputQueueSize  = 16
	outputChunkSize = 16 * 1024
	outputInterval  = 16 * time.Millisecond
	drainTimeout    = 300 * time.Millisecond
	closeTimeout    = 5 * time.Second
)

var (
	ErrUnavailable     = errors.New("terminal manager is closed")
	ErrUnknownSession  = errors.New("terminal session not found")
	ErrTooManySessions = errors.New("too many open terminals")
	ErrInputBusy       = errors.New("terminal input queue is busy")
)

// Session identifies a terminal and its explicitly selected starting directory.
type Session struct {
	ID     string `json:"id"`
	CWD    string `json:"cwd"`
	Shell  string `json:"shell"`
	Remote bool   `json:"remote,omitempty"`
}

type shellSpec struct {
	path string
	args []string
	name string
}

// Event contains transient raw output (base64), or a final exit notification.
type Event struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Data     string `json:"data,omitempty"`
	ExitCode *int   `json:"exitCode,omitempty"`
}

type runningSession struct {
	info     Session
	pty      pty.Pty
	cmd      *pty.Cmd
	input    chan string
	stop     chan struct{}
	done     chan struct{}
	stopOnce sync.Once
	exited   atomic.Bool
	resizeMu sync.Mutex
	closing  bool
}

// Manager is safe for concurrent use. The event handler must return promptly;
// a slow consumer naturally throttles reads instead of buffering unbounded IO.
type Manager struct {
	mu       sync.Mutex
	sessions map[string]*runningSession
	closed   bool
	emit     func(Event)
}

func NewManager(emit func(Event)) *Manager {
	if emit == nil {
		emit = func(Event) {}
	}

	return &Manager{
		sessions: make(map[string]*runningSession),
		emit:     emit,
	}
}

// OpenTerminal starts a local shell in an absolute, existing directory.
// No command or shell executable can be selected by an agent or the frontend.
func (m *Manager) OpenTerminal(cwd string, cols, rows int) (Session, error) {
	if err := validateSize(cols, rows); err != nil {
		return Session{}, err
	}

	directory, err := validateDirectory(cwd)
	if err != nil {
		return Session{}, err
	}

	shell, err := defaultShell()
	if err != nil {
		return Session{}, err
	}

	return m.open(directory, directory, shell, false, cols, rows)
}

// OpenRemoteTerminal starts only the validated target's fixed interactive
// transport. The local process starts in a local home directory, never in
// an unverified remote path. Closing the transport cannot prove that all
// detached jobs on the remote machine have stopped.
func (m *Manager) OpenRemoteTerminal(target workspacehost.Target, cols, rows int) (Session, error) {
	if err := validateSize(cols, rows); err != nil {
		return Session{}, err
	}

	invocation, err := target.TerminalCommand()
	if err != nil {
		return Session{}, err
	}

	home, err := os.UserHomeDir()
	if err != nil {
		return Session{}, err
	}

	localHome, err := validateDirectory(home)
	if err != nil {
		return Session{}, err
	}

	shell := shellSpec{path: invocation.Executable, args: invocation.Args, name: invocation.Name}
	return m.open(localHome, invocation.Directory, shell, true, cols, rows)
}

func (m *Manager) open(localDirectory, displayDirectory string, shell shellSpec, remote bool, cols, rows int) (Session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.closed {
		return Session{}, ErrUnavailable
	}

	if len(m.sessions) >= maxSessions {
		return Session{}, ErrTooManySessions
	}

	session, err := launch(localDirectory, displayDirectory, shell, remote, cols, rows)
	if err != nil {
		return Session{}, err
	}

	m.sessions[session.info.ID] = session

	go m.run(session)

	return session.info, nil
}

func launch(localDirectory, displayDirectory string, shell shellSpec, remote bool, cols, rows int) (*runningSession, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}

	device, err := pty.New()
	if err != nil {
		return nil, fmt.Errorf("open pseudo-terminal: %w", err)
	}

	if err := device.Resize(cols, rows); err != nil {
		_ = device.Close()
		return nil, fmt.Errorf("set terminal size: %w", err)
	}

	cmd := device.Command(shell.path, shell.args...)
	cmd.Dir = localDirectory
	cmd.Env = terminalEnvironment()

	if err := cmd.Start(); err != nil {
		_ = device.Close()
		return nil, fmt.Errorf("start terminal transport: %w", err)
	}

	releaseSlave(device)

	return &runningSession{
		info:  Session{ID: hex.EncodeToString(id[:]), CWD: displayDirectory, Shell: shell.name, Remote: remote},
		pty:   device,
		cmd:   cmd,
		input: make(chan string, inputQueueSize),
		stop:  make(chan struct{}),
		done:  make(chan struct{}),
	}, nil
}

func (m *Manager) run(session *runningSession) {
	readerDone := make(chan struct{})
	writerDone := make(chan struct{})

	go func() {
		defer close(readerDone)

		m.readOutput(session)
	}()

	go func() {
		defer close(writerDone)

		session.writeInput()
	}()

	_ = session.cmd.Wait()
	session.exited.Store(true)
	session.requestStop()
	cleanupShellJobs(session.cmd.Process.Pid)

	// Unix may still have unread bytes; on Windows closing a ConPTY while
	// its output reader is active is required to drain the console.
	select {
	case <-readerDone:
	case <-time.After(drainTimeout):
	}

	session.closeDevice()
	<-readerDone
	<-writerDone

	exitCode := -1
	if session.cmd.ProcessState != nil {
		exitCode = session.cmd.ProcessState.ExitCode()
	}

	m.emit(Event{ID: session.info.ID, Kind: "exit", ExitCode: &exitCode})

	m.mu.Lock()
	delete(m.sessions, session.info.ID)
	close(session.done)
	m.mu.Unlock()
}

func (m *Manager) readOutput(session *runningSession) {
	buffer := make([]byte, outputChunkSize)

	for {
		n, err := session.pty.Read(buffer)
		if n > 0 {
			m.emit(Event{
				ID:   session.info.ID,
				Kind: "output",
				Data: base64.StdEncoding.EncodeToString(buffer[:n]),
			})

			// Limit IPC event frequency even for a very chatty command.
			time.Sleep(outputInterval)
		}

		if err != nil {
			return
		}
	}
}

func (session *runningSession) writeInput() {
	for {
		select {
		case <-session.stop:
			return
		case data := <-session.input:
			if err := writeAll(session.pty, []byte(data)); err != nil {
				session.requestStop()
				return
			}
		}
	}
}

func writeAll(writer io.Writer, data []byte) error {
	for len(data) > 0 {
		count, err := writer.Write(data)
		if err != nil {
			return err
		}

		if count <= 0 {
			return io.ErrShortWrite
		}

		data = data[count:]
	}

	return nil
}

// WriteTerminal queues interactive keyboard or paste input (not shell commands
// from a model). A bounded queue avoids unbounded memory and blocking RPCs.
func (m *Manager) WriteTerminal(id, data string) error {
	if len(data) > inputLimit {
		return errors.New("terminal input exceeds 64 KiB")
	}

	session, err := m.session(id)
	if err != nil {
		return err
	}

	select {
	case <-session.stop:
		return ErrUnknownSession
	default:
	}

	select {
	case session.input <- data:
		return nil
	case <-session.stop:
		return ErrUnknownSession
	default:
		return ErrInputBusy
	}
}

func (m *Manager) ResizeTerminal(id string, cols, rows int) error {
	if err := validateSize(cols, rows); err != nil {
		return err
	}

	session, err := m.session(id)
	if err != nil {
		return err
	}

	session.resizeMu.Lock()
	defer session.resizeMu.Unlock()

	if session.closing {
		return ErrUnknownSession
	}

	return session.pty.Resize(cols, rows)
}

// CloseTerminal is idempotent and waits for shell and IO cleanup.
func (m *Manager) CloseTerminal(id string) error {
	session, err := m.session(id)
	if errors.Is(err, ErrUnknownSession) {
		return nil
	}

	if err != nil {
		return err
	}

	session.requestStop()

	select {
	case <-session.done:
		return nil
	case <-time.After(closeTimeout):
		return errors.New("terminal cleanup timed out")
	}
}

// Shutdown disallows new terminals and closes all active sessions.
func (m *Manager) Shutdown() error {
	m.mu.Lock()
	m.closed = true

	sessions := make([]*runningSession, 0, len(m.sessions))
	for _, session := range m.sessions {
		sessions = append(sessions, session)
	}

	m.mu.Unlock()

	for _, session := range sessions {
		session.requestStop()
	}

	timer := time.NewTimer(closeTimeout)
	defer timer.Stop()

	for _, session := range sessions {
		select {
		case <-session.done:
		case <-timer.C:
			return errors.New("terminal shutdown timed out")
		}
	}

	return nil
}

func (m *Manager) session(id string) (*runningSession, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	session, ok := m.sessions[id]
	if !ok {
		return nil, ErrUnknownSession
	}

	return session, nil
}

func (session *runningSession) requestStop() {
	session.stopOnce.Do(func() {
		close(session.stop)

		if !session.exited.Load() {
			terminateShell(session.pty, session.cmd.Process)
		}
	})
}

func (session *runningSession) closeDevice() {
	session.resizeMu.Lock()
	defer session.resizeMu.Unlock()

	session.closing = true
	_ = session.pty.Close()
}

func validateSize(cols, rows int) error {
	if cols < minDimension || cols > maxDimension || rows < minDimension || rows > maxDimension {
		return fmt.Errorf("terminal dimensions must be between %d and %d", minDimension, maxDimension)
	}

	return nil
}

func validateDirectory(directory string) (string, error) {
	if strings.IndexByte(directory, 0) >= 0 || !filepath.IsAbs(directory) {
		return "", errors.New("select an absolute local workspace directory")
	}

	// A terminal in a network share is deliberately out of scope.
	if strings.HasPrefix(directory, `\\`) || strings.HasPrefix(directory, "//") {
		return "", errors.New("network workspace paths are not supported")
	}

	resolved, err := filepath.EvalSymlinks(directory)
	if err != nil {
		return "", fmt.Errorf("resolve terminal workspace: %w", err)
	}

	info, err := os.Stat(resolved)
	if err != nil {
		return "", fmt.Errorf("inspect terminal workspace: %w", err)
	}

	if !info.IsDir() {
		return "", errors.New("terminal workspace must be a directory")
	}

	return resolved, nil
}

func terminalEnvironment() []string {
	environ := os.Environ()
	result := make([]string, 0, len(environ)+2)

	for _, entry := range environ {
		name, _, _ := strings.Cut(entry, "=")
		if !strings.EqualFold(name, "TERM") && !strings.EqualFold(name, "COLORTERM") {
			result = append(result, entry)
		}
	}

	return append(result, "TERM=xterm-256color", "COLORTERM=truecolor")
}
