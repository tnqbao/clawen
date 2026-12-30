// Package agentruntime coordinates persistent chat turns and local CLI providers.
package agentruntime

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/tokenusage"
	"gauas.local/clawen/internal/toolaction"
)

const (
	MaxConcurrentRuns = 6
	MaxPromptBytes    = 64 * 1024
	MaxResponseBytes  = 4 * 1024 * 1024
	maxTitleBytes     = 256
	operationTimeout  = 15 * time.Second
	runTimeout        = time.Hour
)

var (
	ErrClosed            = errors.New("agent runtime is closed")
	ErrAgent             = errors.New("unknown agent")
	ErrTeamSession       = errors.New("team transcripts are read-only; manage the task from Tasks")
	ErrSession           = errors.New("conversation not found")
	ErrProvider          = errors.New("unknown agent provider")
	ErrNotInstalled      = errors.New("agent CLI is not installed or is unavailable")
	ErrDisabled          = errors.New("agent provider is disabled; enable it in Settings")
	ErrWorkspace         = errors.New("select an existing workspace directory")
	ErrPersonalWorkspace = errors.New("could not access personal chat workspace")
	ErrPrompt            = errors.New("enter a non-empty prompt of at most 64 KiB")
	ErrBusy              = errors.New("this conversation already has a running turn")
	ErrCapacity          = errors.New("six conversations are already running; stop or wait for one")
	ErrStorage           = errors.New("could not access conversation history")
	ErrTitle             = errors.New("conversation title must be at most 256 bytes")
)

type Store interface {
	rosterStore
	CreateSession(context.Context, chatstore.SessionInput) (chatstore.Session, error)
	CreateTeamSession(context.Context, chatstore.SessionInput) (chatstore.Session, error)
	CreateCoordinatorSession(context.Context, chatstore.SessionInput, chatstore.CoordinatorSource) (chatstore.Session, error)
	ResolveCoordinatorSource(context.Context, chatstore.SessionInput, chatstore.CoordinatorSource) (chatstore.Session, error)
	CreatePersonalSession(context.Context, chatstore.SessionInput, string) (chatstore.Session, error)
	GetSession(context.Context, string) (chatstore.Session, error)
	ForkSession(context.Context, chatstore.ForkInput) (chatstore.Session, error)
	ListSessions(context.Context, string) ([]chatstore.Session, error)
	ListMessages(context.Context, string) ([]chatstore.Message, error)
	SearchProjectHistory(context.Context, chatstore.HistorySearchInput) (chatstore.HistorySearchResult, error)
	ListProjectMemory(context.Context, string) ([]chatstore.ProjectMemory, error)
	SaveProjectMemory(context.Context, chatstore.ProjectMemoryInput) (chatstore.ProjectMemory, error)
	DeleteProjectMemory(context.Context, string, string, int64) error
	ResolveProjectContext(context.Context, string, []chatstore.ContextRef) ([]chatstore.ContextPiece, error)
	TeamAssistantTurn(context.Context, string, string) (chatstore.Message, error)
	StartTurnWithModelOptions(context.Context, string, string, string, string) (chatstore.Turn, error)
	SetSessionModelOptions(context.Context, string, string, string) (chatstore.Session, error)
	AppendAssistant(context.Context, string, string) error
	SaveProviderSession(context.Context, string, string) error
	CheckProviderSession(context.Context, chatstore.Session) error
	ReadForkContext(context.Context, string) (chatstore.ForkContext, error)
	FinishTurn(context.Context, string, chatstore.Status, string) error
	FinishTurnWithUsage(context.Context, string, chatstore.Status, string, *tokenusage.Totals) error
	RecoverInterrupted(context.Context) (int64, error)
	Close() error
}

type Registry interface {
	Providers() []agentcli.Provider
	Prepare(agentcli.Request) (agentcli.RunFunc, error)
}

type ProviderInfo struct {
	ID         string              `json:"id"`
	Name       string              `json:"name"`
	Installed  bool                `json:"installed"`
	Enabled    bool                `json:"enabled"`
	AuthStatus agentcli.AuthStatus `json:"authStatus"`
}

type EventKind string

const (
	EventDelta  EventKind = "delta"
	EventStatus EventKind = "status"
	EventError  EventKind = "error"
	EventTool   EventKind = "tool"
)

type Event struct {
	AgentID      string                `json:"agentId"`
	SessionID    string                `json:"sessionId"`
	TurnID       string                `json:"turnId"`
	Kind         EventKind             `json:"kind"`
	Delta        string                `json:"delta,omitempty"`
	Status       chatstore.Status      `json:"status,omitempty"`
	Error        string                `json:"error,omitempty"`
	ToolID       string                `json:"toolId,omitempty"`
	ToolCategory agentcli.ToolCategory `json:"toolCategory,omitempty"`
	ToolStatus   agentcli.ToolStatus   `json:"toolStatus,omitempty"`
	ToolAction   toolaction.Action     `json:"toolAction,omitempty"`
	ToolDetails  *toolaction.Details   `json:"toolDetails,omitempty"`
	StartedAt    int64                 `json:"startedAt,omitempty"`
	UpdatedAt    int64                 `json:"updatedAt,omitempty"`
}

type Service struct {
	contextCache   contextEnvelopeCache
	store          Store
	registry       Registry
	publish        func(Event)
	personalFolder func(agentID string) (string, error)
	remoteTarget   RemoteTargetResolver

	// The lifecycle lock prevents the store from closing during an RPC.
	lifecycle sync.RWMutex
	closed    bool
	closeOnce sync.Once
	closeErr  error

	// Reserve a session before inserting its turn. Other sessions can run
	// concurrently; the lock is not held while a provider is executing.
	runsMu sync.Mutex
	runs   map[string]context.CancelFunc
	wg     sync.WaitGroup
}

func New(store Store, registry Registry, publish func(Event)) (*Service, error) {
	return NewWithPersonalFolder(store, registry, publish, nil)
}

// NewWithPersonalFolder supplies the app-managed scratch resolver. A nil
// resolver keeps explicit workspace-only behavior for standalone callers.
func NewWithPersonalFolder(store Store, registry Registry, publish func(Event), personalFolder func(string) (string, error)) (*Service, error) {
	ctx, cancel := operationContext()
	defer cancel()

	if _, err := store.RecoverInterrupted(ctx); err != nil {
		return nil, ErrStorage
	}

	return &Service{
		store: store, registry: registry, publish: publish, personalFolder: personalFolder,
		runs: make(map[string]context.CancelFunc),
	}, nil
}

func operationContext() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), operationTimeout)
}

// Workspace resolves the user's explicit local directory without exposing
// platform filesystem errors (which can contain private paths).
func Workspace(path string) (string, error) {
	if !filepath.IsAbs(path) {
		return "", ErrWorkspace
	}

	resolved, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return "", ErrWorkspace
	}

	info, err := os.Stat(resolved)
	if err != nil || !info.IsDir() {
		return "", ErrWorkspace
	}

	return resolved, nil
}

func (s *Service) ListProviders() ([]ProviderInfo, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return nil, ErrClosed
	}

	providers := s.registry.Providers()
	result := make([]ProviderInfo, 0, len(providers))

	for _, provider := range providers {
		result = append(result, ProviderInfo{
			ID: string(provider.ID), Name: provider.Name, Installed: provider.Installed, Enabled: provider.Enabled,
			AuthStatus: provider.AuthStatus,
		})
	}

	return result, nil
}

func (s *Service) installedProvider(id string) (agentcli.ProviderID, error) {
	for _, provider := range s.registry.Providers() {
		if string(provider.ID) != id {
			continue
		}

		if !provider.Enabled {
			return "", ErrDisabled
		}

		if !provider.Installed {
			return "", ErrNotInstalled
		}

		return provider.ID, nil
	}

	return "", ErrProvider
}

func (s *Service) CreateSession(input chatstore.SessionInput) (chatstore.Session, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return chatstore.Session{}, ErrClosed
	}

	ctx, cancel := operationContext()
	defer cancel()

	agent, err := s.store.GetAgent(ctx, input.AgentID)
	if errors.Is(err, chatstore.ErrNotFound) {
		return chatstore.Session{}, ErrAgent
	}

	if err != nil {
		return chatstore.Session{}, ErrStorage
	}

	if input.Provider == "" {
		input.Provider = agent.Provider
	}

	if _, err := s.installedProvider(input.Provider); err != nil {
		return chatstore.Session{}, err
	}

	if !s.allowsModelOptions(agentcli.ProviderID(input.Provider), input.Model, input.Effort) {
		return chatstore.Session{}, ErrModelOptions
	}

	if len(input.Title) > maxTitleBytes || !utf8.ValidString(input.Title) {
		return chatstore.Session{}, ErrTitle
	}

	input.Title = strings.TrimSpace(input.Title)

	session, err := s.createConversation(ctx, input, agent.ID)
	if err != nil {
		return chatstore.Session{}, err
	}

	return session, nil
}

func (s *Service) createConversation(ctx context.Context, input chatstore.SessionInput, agentID string) (chatstore.Session, error) {
	if input.WorkspaceID == "" && input.WorkingDir == "" {
		folder, err := s.personalWorkspace(agentID)
		if err != nil {
			return chatstore.Session{}, err
		}

		session, err := s.store.CreatePersonalSession(ctx, input, folder)
		if err != nil {
			return chatstore.Session{}, ErrStorage
		}

		return session, nil
	}

	workspace, err := s.sessionDirectory(ctx, input)
	if err != nil {
		return chatstore.Session{}, err
	}

	input.WorkingDir = workspace
	session, err := s.store.CreateSession(ctx, input)
	if err != nil {
		return chatstore.Session{}, ErrStorage
	}

	return session, nil
}

func (s *Service) personalWorkspace(agentID string) (string, error) {
	if s.personalFolder == nil {
		return "", ErrWorkspace
	}

	folder, err := s.personalFolder(agentID)
	if err != nil {
		return "", ErrPersonalWorkspace
	}

	path, err := Workspace(folder)
	if err != nil || path != folder {
		return "", ErrPersonalWorkspace
	}

	return path, nil
}

func (s *Service) executionWorkspace(session chatstore.Session) (string, error) {
	if session.HostID != "" {
		return session.WorkingDir, nil
	}

	if session.Personal {
		folder, err := s.personalWorkspace(session.AgentID)
		if err != nil || folder != session.WorkingDir {
			return "", ErrPersonalWorkspace
		}

		return folder, nil
	}

	workspace, err := Workspace(session.WorkingDir)
	if err != nil || workspace != session.WorkingDir {
		return "", ErrWorkspace
	}

	return workspace, nil
}

func (s *Service) ListSessions(agentID string) ([]chatstore.Session, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return nil, ErrClosed
	}

	ctx, cancel := operationContext()
	defer cancel()

	sessions, err := s.store.ListSessions(ctx, agentID)
	if err != nil {
		return nil, ErrStorage
	}

	if sessions == nil {
		sessions = []chatstore.Session{}
	}

	return sessions, nil
}

func (s *Service) ListMessages(sessionID string) ([]chatstore.Message, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return nil, ErrClosed
	}

	if strings.TrimSpace(sessionID) == "" {
		return nil, ErrSession
	}

	ctx, cancel := operationContext()
	defer cancel()

	messages, err := s.store.ListMessages(ctx, sessionID)
	if err != nil {
		return nil, ErrStorage
	}

	if messages == nil {
		messages = []chatstore.Message{}
	}

	return messages, nil
}

func (s *Service) Send(sessionID, prompt string) (chatstore.Turn, error) {
	return s.send(sessionID, prompt, nil)
}

func (s *Service) SendWithContext(sessionID, prompt string, refs []chatstore.ContextRef) (chatstore.Turn, error) {
	if len(refs) == 0 || len(refs) > chatstore.MaxContextSources {
		return chatstore.Turn{}, ErrSelectedContext
	}
	return s.send(sessionID, prompt, refs)
}

func (s *Service) send(sessionID, prompt string, refs []chatstore.ContextRef) (chatstore.Turn, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return chatstore.Turn{}, ErrClosed
	}

	if strings.TrimSpace(sessionID) == "" {
		return chatstore.Turn{}, ErrSession
	}

	if strings.TrimSpace(prompt) == "" || len(prompt) > MaxPromptBytes || !utf8.ValidString(prompt) {
		return chatstore.Turn{}, ErrPrompt
	}

	s.runsMu.Lock()
	defer s.runsMu.Unlock()

	if _, exists := s.runs[sessionID]; exists {
		return chatstore.Turn{}, ErrBusy
	}

	if len(s.runs) >= MaxConcurrentRuns {
		return chatstore.Turn{}, ErrCapacity
	}

	ctx, cancel := operationContext()
	defer cancel()

	session, err := s.store.GetSession(ctx, sessionID)
	if errors.Is(err, chatstore.ErrNotFound) {
		return chatstore.Turn{}, ErrSession
	}

	if err != nil {
		return chatstore.Turn{}, ErrStorage
	}

	if session.TeamManaged {
		return chatstore.Turn{}, ErrTeamSession
	}

	workspace, err := s.executionWorkspace(session)
	if err != nil {
		return chatstore.Turn{}, err
	}

	agent, err := s.store.GetAgent(ctx, session.AgentID)
	if errors.Is(err, chatstore.ErrNotFound) {
		return chatstore.Turn{}, ErrAgent
	}

	if err != nil {
		return chatstore.Turn{}, ErrStorage
	}

	switch err := s.store.CheckProviderSession(ctx, session); {
	case errors.Is(err, chatstore.ErrProviderSessionOwned):
		return chatstore.Turn{}, err
	case err != nil:
		return chatstore.Turn{}, ErrStorage
	}
	inherited, err := s.inheritedPrompt(ctx, session, prompt)
	if err != nil {
		return chatstore.Turn{}, err
	}
	inherited, err = s.contextPrompt(ctx, session, inherited, refs)
	if err != nil {
		return chatstore.Turn{}, err
	}
	run, err := s.prepareRun(session, agent, inherited, workspace)
	if err != nil {
		return chatstore.Turn{}, err
	}

	return s.startPreparedTurn(ctx, session, prompt, run, nil)
}

func (s *Service) prepareRun(session chatstore.Session, agent chatstore.Agent, prompt, workspace string) (agentcli.RunFunc, error) {
	request := agentcli.Request{
		Provider: agentcli.ProviderID(session.Provider), Prompt: configuredPrompt(agent, prompt), WorkingDirectory: workspace,
		SessionID: session.ProviderSessionID, Model: session.Model, Effort: session.Effort,
	}

	if session.HostID != "" {
		return s.prepareRemoteRun(session, request)
	}

	run, err := s.registry.Prepare(request)
	if err != nil {
		return nil, providerPreparationError(err)
	}

	return run, nil
}

// Caller owns runsMu. The optional callback commits team correlation before
// any provider process can begin; an unsuccessful callback never launches it.
func (s *Service) startPreparedTurn(ctx context.Context, session chatstore.Session, prompt string, run agentcli.RunFunc, beforeLaunch func(chatstore.Session, chatstore.Turn) error) (chatstore.Turn, error) {
	turn, err := s.store.StartTurnWithModelOptions(ctx, session.ID, prompt, session.Model, session.Effort)
	if errors.Is(err, chatstore.ErrRemoteResumeBlocked) {
		return chatstore.Turn{}, err
	}
	if errors.Is(err, chatstore.ErrConflict) {
		return chatstore.Turn{}, ErrBusy
	}

	if err != nil {
		return chatstore.Turn{}, ErrStorage
	}

	if beforeLaunch != nil {
		if err := beforeLaunch(session, turn); err != nil {
			writeCtx, cancel := operationContext()
			defer cancel()
			if s.store.FinishTurn(writeCtx, turn.ID, chatstore.StatusFailed, "Team task was not admitted.") != nil {
				return chatstore.Turn{}, ErrStorage
			}
			return chatstore.Turn{}, err
		}
	}

	runCtx, stop := context.WithTimeout(context.Background(), runTimeout)
	s.runs[session.ID] = stop
	s.wg.Add(1)

	go s.execute(runCtx, stop, session, turn, run)

	return turn, nil
}

func providerPreparationError(err error) error {
	switch {
	case errors.Is(err, agentcli.ErrModelOptions):
		return ErrModelOptions
	case errors.Is(err, agentcli.ErrProviderDisabled):
		return ErrDisabled
	case errors.Is(err, agentcli.ErrProviderNotInstalled):
		return ErrNotInstalled
	default:
		return ErrProvider
	}
}

// Cancel is idempotent so a completed turn racing the stop button is safe.
func (s *Service) Cancel(sessionID string) error {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		return ErrClosed
	}

	if strings.TrimSpace(sessionID) == "" {
		return ErrSession
	}

	s.runsMu.Lock()
	defer s.runsMu.Unlock()

	if cancel, exists := s.runs[sessionID]; exists {
		cancel()
	}

	return nil
}

func (s *Service) emit(event Event) {
	s.lifecycle.RLock()
	closed := s.closed
	s.lifecycle.RUnlock()

	if !closed && s.publish != nil {
		s.publish(event)
	}
}

// Close cancels and joins all provider processes before the store is closed.
// CLI adapters are responsible for cancelling the whole subprocess group.
func (s *Service) Close() error {
	s.closeOnce.Do(func() {
		s.lifecycle.Lock()
		s.closed = true
		s.lifecycle.Unlock()

		s.runsMu.Lock()
		for _, cancel := range s.runs {
			cancel()
		}
		s.runsMu.Unlock()

		s.wg.Wait()
		s.closeErr = s.store.Close()
	})

	return s.closeErr
}
