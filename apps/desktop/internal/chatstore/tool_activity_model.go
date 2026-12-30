package chatstore

import "gauas.local/clawen/internal/toolaction"

// ToolActivity contains only the normalized, redacted tool lifecycle state.
// IDs are scoped to a turn; raw provider identifiers and payloads are omitted.
type ToolActivity struct {
	SessionID    string              `json:"sessionId"`
	TurnID       string              `json:"turnId"`
	ToolID       string              `json:"toolId"`
	ToolCategory string              `json:"toolCategory"`
	ToolStatus   string              `json:"toolStatus"`
	ToolAction   string              `json:"toolAction"`
	ToolDetails  *toolaction.Details `json:"toolDetails,omitempty"`
	StartedAt    int64               `json:"startedAt,omitempty"`
	UpdatedAt    int64               `json:"updatedAt,omitempty"`
}
