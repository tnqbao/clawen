// Package chatstore persists local agent conversations and their streaming turns.
package chatstore

import (
	"errors"
	"time"

	"gauas.local/clawen/internal/tokenusage"
)

// Status records a session's latest turn state or an individual message state.
type Status string

const (
	StatusIdle        Status = "idle"
	StatusRunning     Status = "running"
	StatusCompleted   Status = "completed"
	StatusFailed      Status = "failed"
	StatusCancelled   Status = "cancelled"
	StatusInterrupted Status = "interrupted"

	RoleUser      = "user"
	RoleAssistant = "assistant"
)

var (
	ErrNotFound = errors.New("chatstore: record not found")
	ErrConflict = errors.New("chatstore: invalid turn transition")
	ErrInvalid  = errors.New("chatstore: invalid input")
)

type SessionInput struct {
	AgentID     string `json:"agentId"`
	WorkspaceID string `json:"workspaceId"`
	Provider    string `json:"provider"`
	Model       string `json:"model"`
	Effort      string `json:"effort"`
	WorkingDir  string `json:"workingDir"`
	Title       string `json:"title"`
}

type Session struct {
	ForkSourceSessionID  string   `json:"forkSourceSessionId,omitempty"`
	ForkSourceMessageID  string   `json:"forkSourceMessageId,omitempty"`
	ForkMode             ForkMode `json:"forkMode,omitempty"`
	ForkContextMode      string   `json:"forkContextMode,omitempty"`
	ForkContextTruncated bool     `json:"forkContextTruncated"`

	HostID              string `json:"hostId,omitempty"`
	HostScope           string `json:"-"`
	RemoteResumeBlocked bool   `json:"remoteResumeBlocked,omitempty"`

	ID                string    `json:"id"`
	AgentID           string    `json:"agentId"`
	WorkspaceID       string    `json:"workspaceId"`
	ProjectID         string    `json:"projectId"`
	Personal          bool      `json:"personal"`
	TeamManaged       bool      `json:"teamManaged"`
	TeamSource        bool      `json:"teamSource"`
	Provider          string    `json:"provider"`
	Model             string    `json:"model"`
	Effort            string    `json:"effort"`
	WorkingDir        string    `json:"workingDir"`
	Title             string    `json:"title"`
	ProviderSessionID string    `json:"providerSessionId"`
	Status            Status    `json:"status"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

type Message struct {
	TokenUsage *tokenusage.Totals `json:"tokenUsage,omitempty"`
	ID         string             `json:"id"`
	SessionID  string             `json:"sessionId"`
	TurnID     string             `json:"turnId"`
	Model      string             `json:"model"`
	Effort     string             `json:"effort"`
	Role       string             `json:"role"`
	Content    string             `json:"content"`
	Error      string             `json:"error"`
	Status     Status             `json:"status"`
	Sequence   int64              `json:"sequence"`
	CreatedAt  time.Time          `json:"createdAt"`
	UpdatedAt  time.Time          `json:"updatedAt"`
}

type Turn struct {
	ID        string  `json:"id"`
	SessionID string  `json:"sessionId"`
	User      Message `json:"user"`
	Assistant Message `json:"assistant"`
}

func (s Status) terminal() bool {
	switch s {
	case StatusCompleted, StatusFailed, StatusCancelled, StatusInterrupted:
		return true
	default:
		return false
	}
}
