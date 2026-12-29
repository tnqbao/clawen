package agentcli

import (
	"bytes"
	"encoding/json"
	"strings"
)

type claudeAdapter struct{}

func (claudeAdapter) provider() Provider {
	return Provider{ID: Claude, Name: "Claude Code", Executable: "claude"}
}

func (claudeAdapter) args(req Request) []string {
	// Restricted mode confines built-in file tools to the selected workspace.
	// Supply no command/edit tools and explicitly deny MCP tools and prompts.
	args := []string{
		"--print", "--input-format", "text", "--output-format", "stream-json",
		"--verbose", "--include-partial-messages",
		"--restricted", "--permission-mode", "plan",
		"--permission-prompts", "none",
		"--tools", "Read,Grep,Glob",
		"--disallowedTools", "mcp__*",
		"--strict-mcp-config", "--mcp-config", `{"mcpServers":{}}`,
		"--no-chrome",
	}

	args = appendModelArgs(args, req)

	if req.SessionID != "" {
		args = append(args, "--resume", req.SessionID)
	}

	return args
}

func (claudeAdapter) parser() eventParser {
	return &claudeParser{completedEvents: make(map[string]bool)}
}

type claudeContent struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
	Content   json.RawMessage `json:"content"`
}

type claudeContents []claudeContent

func (c *claudeContents) UnmarshalJSON(data []byte) error {
	// User messages may contain a plain prompt string. Only structured
	// content blocks are relevant to display or tool lifecycle handling.
	if bytes.HasPrefix(bytes.TrimSpace(data), []byte{'"'}) {
		*c = nil
		return nil
	}

	return json.Unmarshal(data, (*[]claudeContent)(c))
}

type claudeMessage struct {
	ID      string         `json:"id"`
	Content claudeContents `json:"content"`
}

type claudeEvent struct {
	Type            string          `json:"type"`
	UUID            string          `json:"uuid"`
	Subtype         string          `json:"subtype"`
	SessionID       string          `json:"session_id"`
	ParentToolUseID string          `json:"parent_tool_use_id"`
	IsError         bool            `json:"is_error"`
	Result          string          `json:"result"`
	Usage           json.RawMessage `json:"usage"`
	Message         claudeMessage   `json:"message"`
	Event           struct {
		Type    string        `json:"type"`
		Index   int           `json:"index"`
		Message claudeMessage `json:"message"`
		Content claudeContent `json:"content_block"`
		Delta   claudeContent `json:"delta"`
	} `json:"event"`
}

type claudeParser struct {
	messageID       string
	blockIndex      int
	blockActive     bool
	blockText       strings.Builder
	completedEvents map[string]bool
}

func (p *claudeParser) parse(line []byte, s *streamState) error {
	var event claudeEvent
	if err := decodeEvent(line, &event); err != nil {
		return err
	}

	if event.ParentToolUseID != "" {
		return nil
	}

	switch event.Type {
	case "system":
		if event.Subtype == "init" {
			return s.start(event.SessionID)
		}
	case "stream_event":
		return p.partial(event, s)
	case "assistant":
		return p.assistant(event, s)
	case "user":
		p.toolResults(event, s)
	case "result":
		return p.result(event, s)
	}

	return nil
}

func (p *claudeParser) partial(event claudeEvent, s *streamState) error {
	part := event.Event
	switch part.Type {
	case "message_start":
		p.messageID = part.Message.ID
		p.blockActive = false
		p.blockText.Reset()
	case "content_block_start":
		p.blockIndex = part.Index
		p.blockActive = true
		p.blockText.Reset()

		switch part.Content.Type {
		case "text":
			return p.appendBlock(part.Index, part.Content.Text, s)
		case "tool_use":
			s.tool(part.Content.ID, claudeToolCategory(part.Content.Name), ToolRunning, claudeToolAction(part.Content.Name), claudeToolDetails(part.Content.Name))
		}
	case "content_block_delta":
		if part.Delta.Type == "text_delta" {
			return p.appendBlock(part.Index, part.Delta.Text, s)
		}
	case "content_block_stop", "message_stop":
		p.blockActive = false
	}

	return nil
}

func (p *claudeParser) appendBlock(index int, delta string, s *streamState) error {
	if !p.blockActive || index != p.blockIndex || index < 0 {
		return ErrInvalidStream
	}

	if err := s.text(delta); err != nil {
		return err
	}

	p.blockText.WriteString(delta)
	return nil
}

func (p *claudeParser) assistant(event claudeEvent, s *streamState) error {
	message := event.Message
	if message.ID == "" {
		return ErrInvalidStream
	}

	if event.UUID != "" && p.completedEvents[event.UUID] {
		return nil
	}

	// Claude emits a separate AssistantMessage per completed content block,
	// even when several blocks share the same message ID. With partial
	// streaming this complete block precedes content_block_stop.
	for index, content := range message.Content {
		switch content.Type {
		case "tool_use":
			s.tool(content.ID, claudeToolCategory(content.Name), ToolRunning, claudeToolAction(content.Name), claudeToolDetails(content.Name))
			continue
		case "text":
		default:
			continue
		}

		previous := ""
		if p.blockActive && p.messageID == message.ID &&
			(len(message.Content) == 1 || index == p.blockIndex) {
			previous = p.blockText.String()
		}

		if !strings.HasPrefix(content.Text, previous) {
			return ErrInvalidStream
		}

		if err := s.text(strings.TrimPrefix(content.Text, previous)); err != nil {
			return err
		}
	}

	if event.UUID != "" {
		p.completedEvents[event.UUID] = true
	}

	return nil
}

func (p *claudeParser) toolResults(event claudeEvent, s *streamState) {
	for _, content := range event.Message.Content {
		if content.Type != "tool_result" {
			continue
		}

		status := ToolCompleted
		if content.IsError {
			status = ToolFailed
		}

		// A result without a known start may belong to history. It is not
		// sufficient evidence to create a new tool activity row.
		s.tool(content.ToolUseID, "", status, "", claudeResultDetails(s.tools[content.ToolUseID], content.Content, status))
	}
}

func (p *claudeParser) result(event claudeEvent, s *streamState) error {
	if event.IsError || event.Subtype != "success" {
		s.rejected = true
		s.diagnostic = classifyFailure(event.Result)
		return nil
	}

	if err := s.start(event.SessionID); err != nil {
		return err
	}

	if s.textBytes == 0 {
		if err := s.text(event.Result); err != nil {
			return err
		}
	}

	s.captureUsage(event.Usage, Claude)
	s.complete = true
	return nil
}
