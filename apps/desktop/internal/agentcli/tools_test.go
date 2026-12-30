package agentcli

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"gauas.local/clawen/internal/toolaction"
)

func toolEvents(t *testing.T, events []Event) []Event {
	t.Helper()

	var tools []Event
	for _, event := range events {
		if event.Kind == ToolActivity {
			if event.StartedAt <= 0 || event.UpdatedAt < event.StartedAt {
				t.Fatal("invalid tool timestamps")
			}
			tools = append(tools, event)

			data, err := json.Marshal(event)
			if err != nil {
				t.Fatal(err)
			}

			if strings.Contains(string(data), "private-secret") {
				t.Fatal("tool event leaked raw provider data")
			}
		}
	}

	for index := range tools {
		tools[index].StartedAt, tools[index].UpdatedAt = 0, 0
		tools[index].ToolDetails = nil
	}
	return tools
}

func expectedTool(id string, category ToolCategory, status ToolStatus, actions ...toolaction.Action) Event {
	action := toolaction.Generic
	if len(actions) > 0 {
		action = actions[0]
	}
	return Event{Kind: ToolActivity, SessionID: testSession, ToolID: id, ToolCategory: category, ToolStatus: status, ToolAction: action}
}

func TestCodexToolLifecycle(t *testing.T) {
	fixture := `{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"item.started","item":{"id":"private-secret-id","type":"command_execution","status":"in_progress","command":"/bin/bash -lc 'rg private-secret src'"}}
{"type":"item.updated","item":{"id":"private-secret-id","type":"command_execution","status":"in_progress","aggregated_output":"private-secret output"}}
{"type":"item.completed","item":{"id":"private-secret-id","type":"command_execution","status":"completed","exit_code":3}}
{"type":"item.completed","item":{"id":"private-secret-id","type":"command_execution","status":"completed","exit_code":0}}
{"type":"item.completed","item":{"id":"file","type":"file_change","status":"completed","changes":[{"path":"private-secret path"}]}}
{"type":"item.started","item":{"id":"mcp","type":"mcp_tool_call","tool":"private-secret tool","arguments":{"value":"private-secret"}}}
{"type":"item.completed","item":{"id":"mcp","type":"mcp_tool_call","status":"failed","error":{"message":"private-secret"}}}
{"type":"item.started","item":{"id":"web","type":"web_search","query":"private-secret"}}
{"type":"item.completed","item":{"id":"web","type":"web_search","results":["private-secret"]}}
{"type":"item.started","item":{"id":"unknown","type":"unknown"}}
{"type":"item.completed","item":{"id":"plan","type":"todo_list","items":[{"text":"private-secret"}]}}
{"type":"item.completed","item":{"id":"result","type":"function_call_output","result":"private-secret"}}
{"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"Answer"}}
{"type":"turn.completed"}
`

	state, events, err := parseFixture(t, codexAdapter{}.parser(), fixture)
	if err != nil || !state.complete {
		t.Fatalf("parsed stream: %v", err)
	}

	want := []Event{
		expectedTool("tool-1", ToolCommand, ToolRunning, toolaction.SearchCode),
		expectedTool("tool-1", ToolCommand, ToolFailed, toolaction.SearchCode),
		expectedTool("tool-2", ToolFile, ToolCompleted, toolaction.EditFile),
		expectedTool("tool-3", ToolMCP, ToolRunning, toolaction.MCP),
		expectedTool("tool-3", ToolMCP, ToolFailed, toolaction.MCP),
		expectedTool("tool-4", ToolWeb, ToolRunning, toolaction.SearchWeb),
		expectedTool("tool-4", ToolWeb, ToolCompleted, toolaction.SearchWeb),
	}

	if got := toolEvents(t, events); !reflect.DeepEqual(got, want) {
		t.Fatalf("tool lifecycle: %+v, want %+v", got, want)
	}

	if events[len(events)-1].Kind != TextDelta || events[len(events)-1].Text != "Answer" {
		t.Fatal("tool activity interfered with normal response text")
	}
}

func TestClaudeToolLifecycle(t *testing.T) {
	fixture := `{"type":"system","subtype":"init","session_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"user","message":{"content":"plain user prompt"}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"unknown-historical","content":"private-secret historical output"}]}}
{"type":"stream_event","event":{"type":"message_start","message":{"id":"message"}}}
{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"private-secret-id","name":"Read","input":{"file_path":"private-secret path"}}}}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"private-secret"}}}
{"type":"assistant","uuid":"tool-a","message":{"id":"message","content":[{"type":"tool_use","id":"private-secret-id","name":"Read","input":{"file_path":"private-secret"}}]}}
{"type":"stream_event","event":{"type":"content_block_stop","index":0}}
{"type":"assistant","uuid":"tool-b","message":{"id":"message","content":[{"type":"tool_use","id":"second","name":"Grep"}]}}
{"type":"assistant","uuid":"tool-c","parent_tool_use_id":"nested","message":{"id":"message","content":[{"type":"tool_use","id":"child","name":"Bash"}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"private-secret-id","content":"private-secret output"}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"second","is_error":true,"content":"private-secret error"}]}}
{"type":"assistant","uuid":"answer","message":{"id":"final","content":[{"type":"text","text":"Answer"}]}}
{"type":"result","subtype":"success","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"Answer"}
`

	state, events, err := parseFixture(t, claudeAdapter{}.parser(), fixture)
	if err != nil || !state.complete {
		t.Fatalf("parsed stream: %v", err)
	}

	want := []Event{
		expectedTool("tool-1", ToolFile, ToolRunning, toolaction.ReadFile),
		expectedTool("tool-2", ToolSearch, ToolRunning, toolaction.SearchCode),
		expectedTool("tool-1", ToolFile, ToolCompleted, toolaction.ReadFile),
		expectedTool("tool-2", ToolSearch, ToolFailed, toolaction.SearchCode),
	}

	if got := toolEvents(t, events); !reflect.DeepEqual(got, want) {
		t.Fatalf("tool lifecycle: %+v, want %+v", got, want)
	}
}

func TestUnfinishedToolNeverClaimsCompletion(t *testing.T) {
	for _, tt := range []struct {
		name string
		err  error
		want ToolStatus
	}{
		{"successful turn missing tool result", nil, ToolFailed},
		{"provider failure", errors.New("failure"), ToolFailed},
		{"cancelled turn", context.Canceled, ToolCancelled},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var events []Event
			state := &streamState{sessionID: testSession, emit: func(e Event) { events = append(events, e) }}
			state.tool("raw", ToolCommand, ToolRunning, "")
			state.finishTools(tt.err)
			state.finishTools(tt.err)

			want := []Event{
				expectedTool("tool-1", ToolCommand, ToolRunning),
				expectedTool("tool-1", ToolCommand, tt.want),
			}

			if !reflect.DeepEqual(toolEvents(t, events), want) {
				t.Fatalf("terminal tool state: %+v, want %+v", events, want)
			}
		})
	}
}

func TestTextOnlyTurnHasNoTools(t *testing.T) {
	codex := `{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"Text only"}}
{"type":"turn.completed"}
`
	claude := `{"type":"system","subtype":"init","session_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"assistant","message":{"id":"answer","content":[{"type":"text","text":"Text only"}]}}
{"type":"result","subtype":"success","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"Text only"}
`

	for _, fixture := range []struct {
		parser eventParser
		data   string
	}{
		{codexAdapter{}.parser(), codex},
		{claudeAdapter{}.parser(), claude},
	} {
		state, events, err := parseFixture(t, fixture.parser, fixture.data)

		if err != nil || !state.complete || len(toolEvents(t, events)) != 0 {
			t.Fatalf("text-only turn: %+v, %v", events, err)
		}
	}
}

func TestCodexWaitActivityRequiresEvidence(t *testing.T) {
	fixture := `{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"item.started","item":{"id":"private-secret-delay","type":"tool_call","name":"clock.wait","arguments":{"seconds":5,"ignored":"private-secret"}}}
{"type":"item.completed","item":{"id":"private-secret-delay","type":"tool_call","status":"completed"}}
{"type":"item.started","item":{"id":"unknown","type":"tool_call","name":"private-secret","arguments":{"seconds":5}}}
{"type":"item.completed","item":{"id":"unknown","type":"tool_call","status":"completed"}}
{"type":"item.completed","item":{"id":"object","type":"tool_call","tool":{"name":"wait"},"status":"completed"}}
{"type":"item.completed","item":{"id":"conflict","type":"tool_call","name":"wait","tool":"private-secret","status":"completed"}}
{"type":"item.started","item":{"id":"delay-shell","type":"command_execution","command":"sleep 5"}}
{"type":"item.completed","item":{"id":"delay-shell","type":"command_execution","status":"completed","exit_code":0}}
{"type":"item.completed","item":{"id":"compound","type":"command_execution","command":"sleep 5; echo private-secret","status":"completed"}}
{"type":"item.completed","item":{"id":"named-mcp","type":"mcp_tool_call","name":"wait","status":"completed"}}
{"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"Done"}}
{"type":"turn.completed"}
`
	state, events, err := parseFixture(t, codexAdapter{}.parser(), fixture)
	if err != nil || !state.complete {
		t.Fatalf("parsed stream: %v", err)
	}
	want := []Event{
		expectedTool("tool-1", ToolOther, ToolRunning, toolaction.Wait),
		expectedTool("tool-1", ToolOther, ToolCompleted, toolaction.Wait),
		expectedTool("tool-2", ToolOther, ToolRunning),
		expectedTool("tool-2", ToolOther, ToolCompleted),
		expectedTool("tool-3", ToolOther, ToolCompleted),
		expectedTool("tool-4", ToolOther, ToolCompleted),
		expectedTool("tool-5", ToolCommand, ToolRunning, toolaction.Wait),
		expectedTool("tool-5", ToolCommand, ToolCompleted, toolaction.Wait),
		expectedTool("tool-6", ToolCommand, ToolCompleted),
		expectedTool("tool-7", ToolMCP, ToolCompleted, toolaction.MCP),
	}
	if got := toolEvents(t, events); !reflect.DeepEqual(got, want) {
		t.Fatalf("wait lifecycle: %+v, want %+v", got, want)
	}
}
