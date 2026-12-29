package agentcli

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"gauas.local/clawen/internal/toolaction"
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
	id        string
	category  ToolCategory
	status    ToolStatus
	action    toolaction.Action
	startedAt int64
}

func (s *streamState) tool(key string, category ToolCategory, status ToolStatus, action toolaction.Action) {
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

		if !toolaction.Valid(action) {
			action = toolaction.Generic
		}
		record = &toolRecord{
			id: "tool-" + strconv.Itoa(len(s.tools)+1), category: category, action: action, startedAt: time.Now().UnixMilli(),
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
		ToolAction: record.action, StartedAt: record.startedAt, UpdatedAt: time.Now().UnixMilli(),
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
	case "web_search", "browser_use", "browser_action":
		return ToolWeb
	case "tool_call", "collab_tool_call", "app_tool_call":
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

func codexToolAction(itemType, command string, names ...json.RawMessage) toolaction.Action {
	switch itemType {
	case "command_execution":
		return commandAction(command)
	case "file_change":
		return toolaction.EditFile
	case "web_search":
		return toolaction.SearchWeb
	case "mcp_tool_call":
		return toolaction.MCP
	case "browser_use", "browser_action":
		return toolaction.Browser
	case "app_tool_call":
		return toolaction.App
	case "tool_call":
		if commandAction(command) == toolaction.Wait || explicitWaitTool(names) {
			return toolaction.Wait
		}
	}
	return toolaction.Generic
}

// Only explicitly named wait tools qualify. A generic tool event, timing,
// prompt, arbitrary suffix or a conflicting/unknown name is not evidence.
// Raw provider names never leave the parser.
func explicitWaitTool(names []json.RawMessage) bool {
	found := false
	for _, raw := range names {
		if len(raw) == 0 || string(raw) == "null" {
			continue
		}
		var name string
		if err := json.Unmarshal(raw, &name); err != nil {
			return false
		}
		switch name {
		case "sleep", "wait", "clock.wait", "functions.wait":
			found = true
		default:
			return false
		}
	}
	return found
}

func claudeToolAction(name string) toolaction.Action {
	switch name {
	case "Bash":
		return toolaction.Terminal
	case "Read":
		return toolaction.ReadFile
	case "Write", "Edit", "MultiEdit", "NotebookEdit":
		return toolaction.EditFile
	case "Grep":
		return toolaction.SearchCode
	case "Glob":
		return toolaction.ListFiles
	case "WebSearch":
		return toolaction.SearchWeb
	case "WebFetch":
		return toolaction.Browser
	}
	if strings.HasPrefix(name, "mcp__") {
		return toolaction.MCP
	}
	return toolaction.Generic
}
