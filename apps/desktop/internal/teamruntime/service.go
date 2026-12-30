// Package teamruntime coordinates explicitly approved project team work using
// the existing shared, read-only CLI runtime and durable team state.
package teamruntime

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"sync"
	"time"

	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
)

const (
	workerLimit      = 2
	maxActiveRuns    = 32
	maxPlanRequests  = 64
	pollInterval     = 250 * time.Millisecond
	operationTimeout = 15 * time.Second
)

var (
	ErrClosed       = errors.New("Team runtime is closed.")
	ErrInput        = errors.New("Select a project chat and eligible teammates with configured providers.")
	ErrRequest      = errors.New("Team plan request not found. Create a new plan to continue.")
	ErrTeamState    = errors.New("Team run is not ready for this action.")
	ErrTeamCapacity = errors.New("Too many active team runs or pending plans.")
)

type Store interface {
	GetAgent(context.Context, string) (chatstore.Agent, error)
	GetSession(context.Context, string) (chatstore.Session, error)
	TeamAssistantPreview(context.Context, string, string) (chatstore.Message, error)
	CommitCoordinatorReply(context.Context, chatstore.CoordinatorReply) error
	ReadProjectOutcomes(context.Context, string) ([]chatstore.ProjectOutcome, error)
	GetWorkspace(context.Context, string) (chatstore.Workspace, error)
	ReadForkContext(context.Context, string) (chatstore.ForkContext, error)
	ProjectPlanRoster(context.Context, string, string, string) ([]chatstore.Agent, error)
	CreateTeamRun(context.Context, teamdomain.CreateRun) (teamdomain.Snapshot, error)
	DecideTeamRun(context.Context, teamdomain.RunDecision) (teamdomain.Snapshot, error)
	ReviseTeamPlan(context.Context, teamdomain.RevisePlan) (teamdomain.Snapshot, error)
	SkipBlockedTeamTask(context.Context, teamdomain.SkipBlockedTask) (teamdomain.Snapshot, error)
	ListTeamRuns(context.Context, string) ([]teamdomain.Run, error)
	ListLeadTeamRuns(context.Context, []chatstore.LeadPageRequest) ([]chatstore.LeadPage, error)
	TeamSnapshots(context.Context, []string) ([]teamdomain.Snapshot, error)
	PendingTeamRuns(context.Context, []string, []string) ([]chatstore.PendingTeamRun, error)
	TeamSnapshot(context.Context, string) (teamdomain.Snapshot, error)
	TeamLastSequence(context.Context, string) (int64, error)
	TeamEvents(context.Context, string, int64) ([]teamdomain.Event, error)
	TeamEventsBatch(context.Context, []string, int64) ([]teamdomain.Event, error)
	TeamOccupiedWorkers(context.Context) ([]string, error)
	TeamCommandExists(context.Context, string) (bool, error)
	TeamTaskRunID(context.Context, string) (string, error)
	StartTeamAttempt(context.Context, teamdomain.StartAttempt) (teamdomain.Attempt, error)
	BindTeamAttempt(context.Context, teamdomain.BindAttempt) (teamdomain.Attempt, error)
	FinishTeamAttempt(context.Context, teamdomain.FinishAttempt) (teamdomain.Attempt, error)
	FailTeamTask(context.Context, teamdomain.TaskFailure) (teamdomain.Snapshot, error)
	BindTeamReport(context.Context, teamdomain.BindReport) (teamdomain.Snapshot, error)
	RetryTeamTask(context.Context, teamdomain.TaskCommand) (teamdomain.Snapshot, error)
	CancelTeamTask(context.Context, teamdomain.TaskCommand) (teamdomain.Snapshot, error)
	CancelTeamRun(context.Context, teamdomain.RunCommand) (teamdomain.Snapshot, error)
	RecoverTeamInterrupted(context.Context) (int64, error)
}

// Runner is implemented by agentruntime.Service. Before-launch is a durable
// correlation gate; no process is invoked before it succeeds.
type Runner interface {
	StartTeamTurn(context.Context, chatstore.SessionInput, string, func(chatstore.Session, chatstore.Turn) error) (chatstore.Session, chatstore.Turn, error)
	StartCoordinatorTurn(context.Context, chatstore.SessionInput, chatstore.CoordinatorSource, string, func(chatstore.Session, chatstore.Turn) error) (chatstore.Session, chatstore.Turn, error)
	TeamTurn(context.Context, string, string) (chatstore.Message, error)
	Cancel(string) error
}

type PlanRequestInput struct {
	LeadAgentID    string   `json:"leadAgentId"`
	WorkspaceID    string   `json:"workspaceId"`
	WorkerAgentIDs []string `json:"workerAgentIds"`
	Goal           string   `json:"goal"`
}

type ProjectPlanRequestInput struct {
	// This explicit user choice authorizes only this bounded read-only plan.
	AutoDispatchReadOnly bool   `json:"autoDispatchReadOnly,omitempty"`
	ConversationReply    bool   `json:"conversationReply,omitempty"`
	LeadAgentID          string `json:"leadAgentId"`
	WorkspaceID          string `json:"workspaceId"`
	Goal                 string `json:"goal"`
	SourceSessionID      string `json:"sourceSessionId,omitempty"`
}

type PlanRequest struct {
	AnswerPreview        string           `json:"answerPreview,omitempty"`
	ReportPending        bool             `json:"reportPending,omitempty"`
	ReportStatus         chatstore.Status `json:"reportStatus,omitempty"`
	ReportPreview        string           `json:"reportPreview,omitempty"`
	ReportCommitted      bool             `json:"reportCommitted,omitempty"`
	ReportError          string           `json:"reportError,omitempty"`
	RunID                string           `json:"runId,omitempty"`
	NoDelegation         bool             `json:"noDelegation,omitempty"`
	AnswerCommitted      bool             `json:"answerCommitted,omitempty"`
	ConversationReply    bool             `json:"conversationReply,omitempty"`
	AutoDispatchReadOnly bool             `json:"autoDispatchReadOnly,omitempty"`
	ProjectRouted        bool             `json:"projectRouted"`
	SourceSessionID      string           `json:"sourceSessionId,omitempty"`
	ID                   string           `json:"id"`
	PlanRequestInput
	SessionID string            `json:"sessionId"`
	TurnID    string            `json:"turnId"`
	Status    teamdomain.Status `json:"status"`
	Error     string            `json:"error,omitempty"`
}

type ProposalResult struct {
	Request  PlanRequest          `json:"request"`
	Snapshot *teamdomain.Snapshot `json:"snapshot,omitempty"`
}

type pendingPlan struct {
	request         PlanRequest
	roster          []chatstore.Agent
	sourceUpdatedAt time.Time
}

type liveAttempt struct {
	attempt teamdomain.Attempt
}

type Service struct {
	store   Store
	runner  Runner
	publish func(teamdomain.Event)

	// All team commands/admission share this lock. Provider IO is asynchronous
	// in agentruntime, not under this lock. A single loop owns dispatch/reaping.
	mu        sync.Mutex
	closed    bool
	active    []string
	live      map[string]liveAttempt
	plans     map[string]pendingPlan
	planOrder []string
	sequences map[string]int64

	stop      chan struct{}
	wake      chan struct{}
	done      chan struct{}
	closeOnce sync.Once
}

func New(store Store, runner Runner, publish func(teamdomain.Event)) (*Service, error) {
	ctx, cancel := context.WithTimeout(context.Background(), operationTimeout)
	defer cancel()
	if _, err := store.RecoverTeamInterrupted(ctx); err != nil {
		return nil, err
	}

	service := &Service{store: store, runner: runner, publish: publish, live: make(map[string]liveAttempt), plans: make(map[string]pendingPlan), sequences: make(map[string]int64), stop: make(chan struct{}), wake: make(chan struct{}, 1), done: make(chan struct{})}
	go service.loop()
	return service, nil
}

func freshKey() string {
	var bytes [16]byte
	// crypto/rand.Read cannot fail on the supported Go toolchain.
	_, _ = rand.Read(bytes[:])
	return hex.EncodeToString(bytes[:])
}

func terminalStatus(status chatstore.Status) (teamdomain.Status, bool) {
	switch status {
	case chatstore.StatusCompleted:
		return teamdomain.Completed, true
	case chatstore.StatusFailed:
		return teamdomain.Failed, true
	case chatstore.StatusCancelled:
		return teamdomain.Cancelled, true
	case chatstore.StatusInterrupted:
		return teamdomain.Interrupted, true
	default:
		return "", false
	}
}

func (s *Service) Close() {
	s.closeOnce.Do(func() {
		s.mu.Lock()
		s.closed = true
		close(s.stop)
		for _, live := range s.live {
			_ = s.runner.Cancel(live.attempt.SessionID)
		}
		for _, plan := range s.plans {
			if plan.request.RunID == "" && plan.request.Status == teamdomain.Running {
				_ = s.runner.Cancel(plan.request.SessionID)
			}
		}
		s.mu.Unlock()
		<-s.done
	})
}

func (s *Service) loop() {
	defer close(s.done)
	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-s.wake:
		case <-ticker.C:
		}
		s.mu.Lock()
		if !s.closed {
			ctx, cancel := context.WithTimeout(context.Background(), operationTimeout)
			s.step(ctx)
			cancel()
		}
		s.mu.Unlock()
	}
}

var _ Runner = (*agentruntime.Service)(nil)
