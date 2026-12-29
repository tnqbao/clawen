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
	details   *toolaction.Details
}

func (s *streamState) tool(key string, category ToolCategory, status ToolStatus, action toolaction.Action, details ...*toolaction.Details) {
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

	if record.status != "" && record.status != ToolRunning {
		return
	}
	if record.action == toolaction.Generic && action != toolaction.Generic && toolaction.Valid(action) {
		record.action = action
	}
	if len(details) == 1 {
		record.details = toolaction.MergeDetails(record.details, details[0])
	}
	if record.status == status {
		return
	}

	s.updateTool(record, status)
}

func (s *streamState) updateTool(record *toolRecord, status ToolStatus) {
	record.status = status

	s.send(Event{
		Kind: ToolActivity, SessionID: s.sessionID,
		ToolID: record.id, ToolCategory: record.category, ToolStatus: status,
		ToolAction: record.action, ToolDetails: record.details, StartedAt: record.startedAt, UpdatedAt: time.Now().UnixMilli(),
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
			if record.details != nil {
				detail := *record.details
				detail.Failure = "missing-result"
				if status == ToolCancelled {
					detail.Failure = "cancelled"
				}
				record.details = &detail
			}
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
		if action := commandAction(command); action != toolaction.Generic {
			return action
		}
		name := recognizedToolName(names...)
		if explicitWaitTool(names) {
			return toolaction.Wait
		}

		// The v0.180.0 exec protocol reports some tool attempts as name-only
		// items. Do not guess their command, output, duration, or success.
		switch name {
		case "local_shell", "write_stdin", "exec_command", "shell_command", "terminal.exec", "shell", "terminal", "functions.exec_command":
			return toolaction.Terminal
		case "view_image":
			return toolaction.ReadFile
		case "apply_patch":
			return toolaction.EditFile
		}
	}
	return toolaction.Generic
}

// Only explicitly named wait tools qualify. A generic tool event, timing,
// prompt, arbitrary suffix or a conflicting/unknown name is not evidence.
// Raw provider names never leave the parser.
func explicitWaitTool(names []json.RawMessage) bool {
	switch recognizedToolName(names...) {
	case "sleep", "wait", "clock.wait", "functions.wait":
		return true
	}
	return false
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
