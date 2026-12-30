package agentcli

import (
	"encoding/json"
	"strings"

	"gauas.local/clawen/internal/toolaction"
)

type codexAdapter struct{}

func (codexAdapter) provider() Provider {
	return Provider{ID: Codex, Name: "Codex", Executable: "codex"}
}

func (codexAdapter) args(req Request) []string {
	// The global options are also available on the resume path; do not ask
	// for approval or grant wider permissions to a resumed thread.
	// Color belongs to the exec parent command. Codex 0.180.0 rejects
	// --color after the resume subcommand, before any model request.
	args := []string{"--sandbox", "read-only", "--ask-for-approval", "never", "exec", "--color", "never"}
	if req.SessionID != "" {
		args = append(args, "resume")
	}

	args = append(args,
		"--json", "--skip-git-repo-check", "--ignore-user-config",
		"-c", `approval_policy="never"`,
		"-c", `sandbox_mode="read-only"`,
		"-c", `web_search="disabled"`,
		"--disable", "apps",
		"--disable", "hooks",
		"--disable", "computer_use",
		"--disable", "browser_use",
		"--disable", "browser_use_external",
		"--disable", "multi_agent",
		"--disable", "multi_agent_v2",
		"--disable", "plugins",
	)

	args = appendModelArgs(args, req)

	if req.SessionID == "" {
		args = append(args, "--no-read-memories", "--no-subagents")
	} else {
		args = append(args, req.SessionID)
	}

	// The explicit "-" reads the prompt from stdin, not process arguments.
	return append(args, "-")
}

func (codexAdapter) parser() eventParser {
	return &codexParser{snapshots: make(map[string]string)}
}

type codexParser struct {
	snapshots map[string]string
}

type codexEvent struct {
	Type     string          `json:"type"`
	ThreadID string          `json:"thread_id"`
	Usage    json.RawMessage `json:"usage"`
	Error    struct {
		Message string `json:"message"`
	} `json:"error"`
	Message string `json:"message"`
	Item    struct {
		ID        string          `json:"id"`
		Type      string          `json:"type"`
		Text      string          `json:"text"`
		Status    string          `json:"status"`
		ExitCode  *int            `json:"exit_code"`
		Command   string          `json:"command"`
		Name      json.RawMessage `json:"name"`
		Tool      json.RawMessage `json:"tool"`
		ToolName  json.RawMessage `json:"tool_name"`
		Arguments json.RawMessage `json:"arguments"`
		Output    json.RawMessage `json:"aggregated_output"`
		Changes   json.RawMessage `json:"changes"`
	} `json:"item"`
}

func (p *codexParser) parse(line []byte, s *streamState) error {
	var event codexEvent
	if err := decodeEvent(line, &event); err != nil {
		return err
	}

	switch event.Type {
	case "thread.started":
		return s.start(event.ThreadID)
	case "item.started", "item.updated", "item.completed":
		return p.item(event, s)
	case "turn.completed":
		s.captureUsage(event.Usage, Codex)
		s.complete = true
	case "turn.failed":
		s.rejected = true
		if failure := classifyFailure(event.Error.Message); failure != nil {
			s.diagnostic = failure
		}
	case "error":
		// Codex may emit transient errors while retrying. Classify only if the run fails.
		if failure := classifyFailure(event.Message); failure != nil {
			s.diagnostic = failure
		}
	}

	return nil
}

func (p *codexParser) item(event codexEvent, s *streamState) error {
	item := event.Item
	if item.Type != "agent_message" {
		if category := codexToolCategory(item.Type); category != "" {
			name := recognizedToolName(item.Name, item.Tool, item.ToolName)
			previous := s.tools[item.ID]
			if name == "" && previous != nil && previous.details != nil && item.Type == "tool_call" {
				name = previous.details.Tool
			}
			command := codexCommand(item.Type, name, item.Command, item.Arguments)
			action := codexToolAction(item.Type, command, item.Name, item.Tool, item.ToolName)
			if previous != nil && previous.action != toolaction.Generic {
				action = previous.action
			}
			status := codexToolStatus(event.Type, item.Status, item.ExitCode)
			var oldDetails *toolaction.Details
			if previous != nil {
				oldDetails = previous.details
			}
			detail := codexToolDetails(item.Type, name, command, action, status, item.ExitCode, item.Arguments, item.Output, item.Changes, oldDetails)
			s.tool(item.ID, category, status, action, detail)
		}

		return nil
	}

	if item.ID == "" {
		return ErrInvalidStream
	}

	// Codex sends text snapshots on item updates and completion, not
	// necessarily token deltas. Deliver only the newly appended suffix.
	previous := p.snapshots[item.ID]
	if !strings.HasPrefix(item.Text, previous) {
		return ErrInvalidStream
	}

	if err := s.text(strings.TrimPrefix(item.Text, previous)); err != nil {
		return err
	}

	p.snapshots[item.ID] = item.Text

	return nil
}
