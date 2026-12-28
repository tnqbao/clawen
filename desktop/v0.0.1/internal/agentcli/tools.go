package agentcli

import (
	"context"
	"errors"
	"strconv"
	"strings"
)

type ToolCategory string
type ToolStatus string

const (
	ToolCommand ToolCategory = "command"
	ToolFile    ToolCategory = "file"
	ToolSearch  ToolCategory = "search"
	ToolWeb     ToolCategory = "web"
	ToolMCP     ToolCategory = "mcp"
	ToolOther   ToolCategory = "tool"

	ToolRunning   ToolStatus = "running"
	ToolCompleted ToolStatus = "completed"
	ToolFailed    ToolStatus = "failed"
	ToolCancelled ToolStatus = "cancelled"

	maxToolItems = 1024
	maxToolKey   = 512
)

type toolRecord struct {
	id       string
	category ToolCategory
	status   ToolStatus
}

func (s *streamState) tool(key string, category ToolCategory, status ToolStatus) {
	// Provider item identifiers and tool names are never exposed directly.
	// A turn-scoped opaque ID prevents unexpected private strings from
	// appearing in the browser and deduplicates lifecycle updates.
	if key == "" || len(key) > maxToolKey || s.sessionID == "" || s.complete || s.rejected {
		return
	}

	record := s.tools[key]
	if record == nil {
		if category == "" || len(s.tools) >= maxToolItems {
			return
		}

		if s.tools == nil {
			s.tools = make(map[string]*toolRecord)
		}

		record = &toolRecord{
			id: "tool-" + strconv.Itoa(len(s.tools)+1), category: category,
		}

		s.tools[key] = record
		s.toolOrder = append(s.toolOrder, record)
	}

	if record.status == status || (record.status != "" && record.status != ToolRunning) {
		return
	}

	s.updateTool(record, status)
}

func (s *streamState) updateTool(record *toolRecord, status ToolStatus) {
	record.status = status

	s.send(Event{
		Kind: ToolActivity, SessionID: s.sessionID,
		ToolID: record.id, ToolCategory: record.category, ToolStatus: status,
	})
}

func (s *streamState) finishTools(err error) {
	status := ToolFailed
	if errors.Is(err, context.Canceled) {
		status = ToolCancelled
	}

	// A turn can terminate before a tool emits its final result. Do not
	// infer successful tool completion from a successful text response.
	for _, record := range s.toolOrder {
		if record.status == ToolRunning {
			s.updateTool(record, status)
		}
	}
}

func codexToolCategory(itemType string) ToolCategory {
	switch itemType {
	case "command_execution":
		return ToolCommand
	case "file_change":
		return ToolFile
	case "mcp_tool_call":
		return ToolMCP
	case "web_search":
		return ToolWeb
	case "tool_call", "collab_tool_call":
		return ToolOther
	default:
		return ""
	}
}

func codexToolStatus(eventType, status string, exitCode *int) ToolStatus {
	switch status {
	case "failed", "error":
		return ToolFailed
	case "declined", "interrupted", "cancelled", "canceled":
		return ToolCancelled
	}

	if exitCode != nil && *exitCode != 0 {
		return ToolFailed
	}

	switch status {
	case "completed":
		return ToolCompleted
	case "in_progress", "running":
		if eventType == "item.completed" {
			return ToolFailed
		}
		return ToolRunning
	default:
		if eventType == "item.completed" {
			return ToolCompleted
		}
		return ToolRunning
	}
}

func claudeToolCategory(name string) ToolCategory {
	switch name {
	case "Bash":
		return ToolCommand
	case "Read", "Write", "Edit", "MultiEdit", "NotebookEdit":
		return ToolFile
	case "Grep", "Glob":
		return ToolSearch
	case "WebSearch", "WebFetch":
		return ToolWeb
	}

	if strings.HasPrefix(name, "mcp__") {
		return ToolMCP
	}

	return ToolOther
}
