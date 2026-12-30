package agentcli

import (
	"encoding/json"

	"gauas.local/clawen/internal/tokenusage"
)

// Only terminal usage is authoritative for an entire CLI turn. Streamed
// partial messages, per-model breakdowns and billing estimates are ignored.
func terminalUsage(raw json.RawMessage, provider ProviderID) *tokenusage.Totals {
	var fields struct {
		Input       *int64 `json:"input_tokens"`
		Output      *int64 `json:"output_tokens"`
		CodexCache  *int64 `json:"cached_input_tokens"`
		ClaudeRead  *int64 `json:"cache_read_input_tokens"`
		ClaudeWrite *int64 `json:"cache_creation_input_tokens"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &fields) != nil {
		return nil
	}

	usage := &tokenusage.Totals{
		InputTokens:  fields.Input,
		OutputTokens: fields.Output,
	}
	switch provider {
	case Codex:
		usage.CacheReadInputTokens = fields.CodexCache
		usage.InputIncludesCache = true
	case Claude:
		usage.CacheReadInputTokens = fields.ClaudeRead
		usage.CacheWriteInputTokens = fields.ClaudeWrite
	default:
		return nil
	}

	if !usage.Valid() {
		return nil
	}

	return usage
}

func (s *streamState) captureUsage(raw json.RawMessage, provider ProviderID) {
	if s.complete {
		return
	}

	s.usage = terminalUsage(raw, provider)
}

func (s *streamState) completedEvent() Event {
	return Event{Kind: Completed, SessionID: s.sessionID, Usage: s.usage}
}
