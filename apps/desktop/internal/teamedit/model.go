// Package teamedit binds reviewed workspace edits to a durable, explicitly
// selected completed team attempt. It never treats provider prose as an action.
package teamedit

import "time"

type Request struct {
	RunID       string         `json:"runId"`
	TaskID      string         `json:"taskId"`
	AttemptID   string         `json:"attemptId"`
	Path        string         `json:"path"`
	Replacement string         `json:"replacement"`
	Key         string         `json:"key"`
	Files       []FileProposal `json:"files,omitempty"`
}

type FileProposal struct {
	Path        string `json:"path"`
	Replacement string `json:"replacement"`
}

type Lookup struct {
	RunID      string `json:"runId"`
	ApprovalID string `json:"approvalId"`
}

type Decision struct {
	Lookup
	ChangeHash string `json:"changeHash"`
	Approve    bool   `json:"approve"`
	Key        string `json:"key"`
}

type RevokeRequest struct {
	Lookup
	ChangeHash string `json:"changeHash"`
	Key        string `json:"key"`
}

type ApplyRequest struct {
	Lookup
	ChangeHash string `json:"changeHash"`
}

type FileReview struct {
	Path         string `json:"path"`
	Before       string `json:"before"`
	After        string `json:"after"`
	BeforeSHA256 string `json:"beforeSHA256"`
	AfterSHA256  string `json:"afterSHA256"`
}

type Detail struct {
	ApprovalID  string       `json:"approvalId"`
	RunID       string       `json:"runId"`
	WorkspaceID string       `json:"workspaceId"`
	AgentID     string       `json:"agentId"`
	TaskID      string       `json:"taskId"`
	AttemptID   string       `json:"attemptId"`
	ChangeHash  string       `json:"changeHash"`
	Files       []FileReview `json:"files"`
	Status      string       `json:"status"`
	ExpiresAt   time.Time    `json:"expiresAt"`
}
