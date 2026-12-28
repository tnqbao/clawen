package chatstore

// ToolActivity contains only the normalized, redacted tool lifecycle state.
// IDs are scoped to a turn; raw provider identifiers and payloads are omitted.
type ToolActivity struct {
	SessionID    string `json:"sessionId"`
	TurnID       string `json:"turnId"`
	ToolID       string `json:"toolId"`
	ToolCategory string `json:"toolCategory"`
	ToolStatus   string `json:"toolStatus"`
}
