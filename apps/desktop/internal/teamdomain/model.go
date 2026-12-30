package teamdomain

import "time"

// Status is the durable lifecycle of a team run, task, or attempt.
type Status string

const (
	Proposed        Status = "proposed"
	Queued          Status = "queued"
	Running         Status = "running"
	Completed       Status = "completed"
	Failed          Status = "failed"
	Cancelled       Status = "cancelled"
	Interrupted     Status = "interrupted"
	Rejected        Status = "rejected"
	WaitingApproval Status = "waiting-approval"
	Blocked         Status = "blocked"
	ReportReady     Status = "report-ready"
	Acknowledged    Status = "acknowledged"
)

const (
	MaxTasks                 = 6
	MaxPlanRevisions         = 32
	MaxRosterWorkers         = 32
	MaxAssignmentReasonBytes = 512
	MaxGoalBytes             = 8 * 1024
	MaxDeliverableBytes      = 4 * 1024
	MaxResultBytes           = 64 * 1024
	MaxErrorBytes            = 1024
	PermissionReadOnly       = "read-only"
	PermissionReviewedEdit   = "reviewed-edit"
)

type Run struct {
	ProjectRouted   bool      `json:"projectRouted"`
	SourceSessionID string    `json:"sourceSessionId,omitempty"`
	ID              string    `json:"id"`
	LeadAgentID     string    `json:"leadAgentId"`
	WorkspaceID     string    `json:"workspaceId"`
	LeadSessionID   string    `json:"leadSessionId"`
	ReportSessionID string    `json:"reportSessionId"`
	ReportTurnID    string    `json:"reportTurnId"`
	Goal            string    `json:"goal"`
	Status          Status    `json:"status"`
	Revision        int       `json:"revision"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

type Task struct {
	Skipped          bool      `json:"skipped"`
	SkipReason       string    `json:"skipReason,omitempty"`
	RequiredSkillIDs []string  `json:"requiredSkillIds,omitempty"`
	AssignmentReason string    `json:"assignmentReason,omitempty"`
	WorkerRole       string    `json:"workerRole,omitempty"`
	ID               string    `json:"id"`
	RunID            string    `json:"runId"`
	WorkerAgentID    string    `json:"workerAgentId"`
	Goal             string    `json:"goal"`
	Deliverable      string    `json:"deliverable"`
	Dependencies     []string  `json:"dependencies"`
	Position         int       `json:"position"`
	Status           Status    `json:"status"`
	Result           string    `json:"result"`
	Error            string    `json:"error"`
	CreatedAt        time.Time `json:"createdAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

type Attempt struct {
	ID         string    `json:"id"`
	TaskID     string    `json:"taskId"`
	RunID      string    `json:"runId"`
	AgentID    string    `json:"agentId"`
	Provider   string    `json:"provider"`
	SessionID  string    `json:"sessionId"`
	TurnID     string    `json:"turnId"`
	Permission string    `json:"permission"`
	Result     string    `json:"result"`
	Error      string    `json:"error"`
	Number     int       `json:"number"`
	Status     Status    `json:"status"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

type Event struct {
	ApprovalID     string    `json:"approvalId,omitempty"`
	Sequence       int64     `json:"sequence"`
	RunID          string    `json:"runId"`
	TaskID         string    `json:"taskId"`
	AttemptID      string    `json:"attemptId"`
	Kind           string    `json:"kind"`
	IdempotencyKey string    `json:"idempotencyKey"`
	Status         Status    `json:"status"`
	CreatedAt      time.Time `json:"createdAt"`
}

type PlanRevision struct {
	Revision  int       `json:"revision"`
	Goal      string    `json:"goal"`
	Tasks     []Task    `json:"tasks"`
	CreatedAt time.Time `json:"createdAt"`
}

type Snapshot struct {
	Revisions    []PlanRevision `json:"revisions"`
	Run          Run            `json:"run"`
	Tasks        []Task         `json:"tasks"`
	Attempts     []Attempt      `json:"attempts"`
	Approvals    []Approval     `json:"approvals"`
	LastSequence int64          `json:"lastSequence"`
}

// TaskSpec IDs are local proposal identifiers. The store generates durable
// task IDs and resolves dependencies before saving the proposal.
type TaskSpec struct {
	RequiredSkillIDs []string `json:"requiredSkillIds,omitempty"`
	AssignmentReason string   `json:"assignmentReason,omitempty"`
	WorkerRole       string   `json:"workerRole,omitempty"`
	ID               string   `json:"id"`
	WorkerAgentID    string   `json:"workerAgentId"`
	Goal             string   `json:"goal"`
	Deliverable      string   `json:"deliverable"`
	Dependencies     []string `json:"dependencies"`
}

type CreateRun struct {
	AutoDispatchReadOnly bool       `json:"autoDispatchReadOnly,omitempty"`
	ProjectRouted        bool       `json:"projectRouted"`
	SourceSessionID      string     `json:"sourceSessionId,omitempty"`
	LeadAgentID          string     `json:"leadAgentId"`
	WorkspaceID          string     `json:"workspaceId"`
	LeadSessionID        string     `json:"leadSessionId"`
	Goal                 string     `json:"goal"`
	Tasks                []TaskSpec `json:"tasks"`
}

// Revision input cannot change the workspace, lead, source or permission mode.
type RevisionTask struct {
	ID               string   `json:"id"`
	WorkerAgentID    string   `json:"workerAgentId"`
	Goal             string   `json:"goal"`
	Deliverable      string   `json:"deliverable"`
	Dependencies     []string `json:"dependencies"`
	RequiredSkillIDs []string `json:"requiredSkillIds,omitempty"`
	AssignmentReason string   `json:"assignmentReason,omitempty"`
}

type RevisePlan struct {
	RunID    string         `json:"runId"`
	Revision int            `json:"revision"`
	Key      string         `json:"key"`
	Goal     string         `json:"goal"`
	Tasks    []RevisionTask `json:"tasks"`
}

type SkipBlockedTask struct {
	TaskID   string `json:"taskId"`
	Revision int    `json:"revision"`
	Key      string `json:"key"`
	Reason   string `json:"reason"`
}

type RunDecision struct {
	RunID    string `json:"runId"`
	Revision int    `json:"revision"`
	Approve  bool   `json:"approve"`
	Key      string `json:"key"`
}

type RunCommand struct {
	RunID string `json:"runId"`
	Key   string `json:"key"`
}

type TaskCommand struct {
	TaskID string `json:"taskId"`
	Key    string `json:"key"`
}

type StartAttempt struct {
	TaskID   string `json:"taskId"`
	Provider string `json:"provider"`
	Key      string `json:"key"`
}

type BindAttempt struct {
	AttemptID string `json:"attemptId"`
	SessionID string `json:"sessionId"`
	TurnID    string `json:"turnId"`
	Key       string `json:"key"`
}

type FinishAttempt struct {
	AttemptID string `json:"attemptId"`
	Status    Status `json:"status"`
	Result    string `json:"result"`
	Error     string `json:"error"`
	Key       string `json:"key"`
}

type BindReport struct {
	RunID     string `json:"runId"`
	SessionID string `json:"sessionId"`
	TurnID    string `json:"turnId"`
	Key       string `json:"key"`
}

type TaskFailure struct {
	TaskID string `json:"taskId"`
	Error  string `json:"error"`
	Key    string `json:"key"`
}
