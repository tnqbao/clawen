package teamdomain

import "time"

type ApprovalStatus string

const (
	ApprovalProposed         ApprovalStatus = "proposed"
	ApprovalApproved         ApprovalStatus = "approved"
	ApprovalRejected         ApprovalStatus = "rejected"
	ApprovalRevoked          ApprovalStatus = "revoked"
	ApprovalConsumed         ApprovalStatus = "consumed"
	ApprovalApplied          ApprovalStatus = "applied"
	ApprovalApplyFailed      ApprovalStatus = "apply-failed"
	ApprovalRecoveryRequired ApprovalStatus = "recovery-required"
)

type Approval struct {
	ID            string         `json:"id"`
	RunID         string         `json:"runId"`
	TaskID        string         `json:"taskId"`
	AttemptID     string         `json:"attemptId"`
	WorkspaceID   string         `json:"workspaceId"`
	AgentID       string         `json:"agentId"`
	Mode          string         `json:"mode"`
	ChangeHash    string         `json:"changeHash"`
	ReviewJSON    string         `json:"reviewJson,omitempty"`
	CanonicalRoot string         `json:"canonicalRoot"`
	Status        ApprovalStatus `json:"status"`
	ExpiresAt     time.Time      `json:"expiresAt"`
	CreatedAt     time.Time      `json:"createdAt"`
	UpdatedAt     time.Time      `json:"updatedAt"`
}

type ApprovalRequest struct {
	ReviewJSON    string
	AttemptID     string
	CanonicalRoot string
	ChangeHash    string
	Key           string
	ExpiresAt     time.Time
}

type ApprovalDecision struct {
	ApprovalID string
	Approve    bool
	Key        string
}

type ApprovalCommand struct {
	ApprovalID string
	Key        string
}

type ApprovalConsume struct {
	ApprovalID    string
	WorkspaceID   string
	AgentID       string
	TaskID        string
	AttemptID     string
	CanonicalRoot string
	ChangeHash    string
}

type ApprovalFinalize struct {
	RecoveryRequired bool
	ApprovalID       string
	Applied          bool
}
