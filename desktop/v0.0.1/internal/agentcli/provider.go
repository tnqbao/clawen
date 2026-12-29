// Package agentcli adapts installed agent CLIs to a common local event stream.
package agentcli

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"

	"gauas.local/clawen/internal/tokenusage"
	"gauas.local/clawen/internal/toolaction"
)

type ProviderID string

const (
	Codex  ProviderID = "codex"
	Claude ProviderID = "claude"
)

type Provider struct {
	ID         ProviderID `json:"id"`
	Name       string     `json:"name"`
	Executable string     `json:"executable"`
	Installed  bool       `json:"installed"`
	Enabled    bool       `json:"enabled"`
	AuthStatus AuthStatus `json:"authStatus"`
}

type Request struct {
	Provider         ProviderID `json:"provider"`
	Prompt           string     `json:"prompt"`
	WorkingDirectory string     `json:"workingDirectory"`
	SessionID        string     `json:"sessionId"`
	Model            string     `json:"model"`
	Effort           string     `json:"effort"`
}

type EventKind string

const (
	SessionStarted EventKind = "session_started"
	TextDelta      EventKind = "text_delta"
	Completed      EventKind = "completed"
	Failed         EventKind = "failed"
	ToolActivity   EventKind = "tool_activity"
)

type Event struct {
	Kind         EventKind           `json:"kind"`
	Text         string              `json:"text,omitempty"`
	SessionID    string              `json:"sessionId,omitempty"`
	ToolID       string              `json:"toolId,omitempty"`
	ToolCategory ToolCategory        `json:"toolCategory,omitempty"`
	ToolStatus   ToolStatus          `json:"toolStatus,omitempty"`
	ToolAction   toolaction.Action   `json:"toolAction,omitempty"`
	ToolDetails  *toolaction.Details `json:"toolDetails,omitempty"`
	StartedAt    int64               `json:"startedAt,omitempty"`
	UpdatedAt    int64               `json:"updatedAt,omitempty"`
	Usage        *tokenusage.Totals  `json:"usage,omitempty"`
}

var (
	ErrInvalidRequest       = errors.New("invalid agent request")
	ErrProviderNotInstalled = errors.New("agent CLI not installed or not available on PATH")
	ErrOutputLimit          = errors.New("agent output exceeds the configured limit")
	ErrInvalidStream        = errors.New("invalid or incomplete agent event stream")
	ErrRunFailed            = errors.New("agent CLI run failed")
)

const maxPromptBytes = 1 << 20

var sessionIDPattern = regexp.MustCompile(`^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$`)

type adapter interface {
	provider() Provider
	args(Request) []string
	parser() eventParser
}

type eventParser interface {
	parse([]byte, *streamState) error
}

type Registry struct {
	adapters      []adapter
	lookPath      func(string) (string, error)
	lookupPackage func(ProviderID) (string, error)

	mu           sync.RWMutex
	settingsPath string
	settings     map[ProviderID]ProviderConfig
	auth         map[ProviderID]authRecord
	authChecks   map[ProviderID]uint64
}

// NewRegistry discovers the supported executable names on the process PATH.
// Installed means the CLI executable is available, not that it is authenticated.
func NewRegistry() *Registry {
	return &Registry{
		adapters:      []adapter{codexAdapter{}, claudeAdapter{}},
		lookPath:      lookupProviderExecutable,
		lookupPackage: lookupPackagedProvider,
		settings:      make(map[ProviderID]ProviderConfig),
		auth:          make(map[ProviderID]authRecord),
		authChecks:    make(map[ProviderID]uint64),
	}
}

func lookupProviderExecutable(name string) (string, error) {
	if runtime.GOOS == "windows" {
		return lookupWindowsProvider(name)
	}

	return exec.LookPath(name)
}

func (r *Registry) Providers() []Provider {
	r.mu.RLock()
	defer r.mu.RUnlock()

	providers := make([]Provider, 0, len(r.adapters))
	for _, a := range r.adapters {
		p := a.provider()
		config := r.config(p.ID)
		launcher, err := r.resolve(a, config)
		p.Installed = err == nil
		p.Enabled = config.Enabled
		p.AuthStatus = r.authStatus(config, launcher, p.Installed)
		providers = append(providers, p)
	}

	return providers
}

func (r *Registry) find(id ProviderID) (adapter, error) {
	for _, a := range r.adapters {
		if a.provider().ID == id {
			return a, nil
		}
	}

	return nil, fmt.Errorf("%w: unknown provider", ErrInvalidRequest)
}

func validateRequest(req Request) error {
	switch {
	case strings.TrimSpace(req.Prompt) == "":
		return fmt.Errorf("%w: prompt is empty", ErrInvalidRequest)
	case len(req.Prompt) > maxPromptBytes:
		return fmt.Errorf("%w: prompt is too large", ErrInvalidRequest)
	case !filepath.IsAbs(req.WorkingDirectory):
		return fmt.Errorf("%w: working directory must be absolute", ErrInvalidRequest)
	case req.SessionID != "" && !sessionIDPattern.MatchString(req.SessionID):
		return fmt.Errorf("%w: session ID must be a UUID", ErrInvalidRequest)
	}

	info, err := os.Stat(req.WorkingDirectory)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("%w: working directory is unavailable", ErrInvalidRequest)
	}

	return nil
}

// RunFunc owns an immutable provider selection for one accepted turn.
type RunFunc func(context.Context, func(Event)) error

// Prepare validates the request and captures its executable and arguments
// before a turn is persisted. Settings changes affect only future turns.
func (r *Registry) Prepare(req Request) (RunFunc, error) {
	if err := validateRequest(req); err != nil {
		return nil, err
	}

	a, err := r.find(req.Provider)
	if err != nil {
		return nil, err
	}

	r.mu.RLock()
	config := r.config(req.Provider)
	launcher, err := r.resolve(a, config)
	r.mu.RUnlock()

	if !config.Enabled {
		return nil, ErrProviderDisabled
	}

	if err != nil {
		return nil, err
	}

	if (req.Model != "" || req.Effort != "") && !r.ModelCapabilities(req.Provider).Allows(req.Model, req.Effort) {
		return nil, ErrModelOptions
	}

	args := append(launcher.prefix, a.args(req)...)
	return func(ctx context.Context, emit func(Event)) error {
		state := &streamState{emit: emit, expectedSessionID: req.SessionID}

		err := runProcess(ctx, launcher.executable, args, req, a.parser(), state)
		state.finishTools(err)

		if err != nil {
			state.send(Event{Kind: Failed, Text: err.Error(), SessionID: state.sessionID})
			return err
		}

		state.send(state.completedEvent())
		return nil
	}, nil
}

// Run executes one turn synchronously. Each event is delivered in order to emit,
// which must return promptly. The caller owns the session and cancellation context.
func (r *Registry) Run(ctx context.Context, req Request, emit func(Event)) error {
	if err := ctx.Err(); err != nil {
		if emit != nil {
			emit(Event{Kind: Failed, Text: err.Error()})
		}

		return err
	}

	run, err := r.Prepare(req)
	if err != nil {
		if emit != nil {
			emit(Event{Kind: Failed, Text: err.Error()})
		}

		return err
	}

	return run(ctx, emit)
}
