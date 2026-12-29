package agentcli

import (
	"errors"
	"reflect"
	"strings"
	"testing"
)

const testSession = "550e8400-e29b-41d4-a716-446655440000"

func parseFixture(t *testing.T, parser eventParser, fixture string) (*streamState, []Event, error) {
	t.Helper()

	var events []Event
	state := &streamState{emit: func(e Event) { events = append(events, e) }}
	err := consumeOutput(strings.NewReader(fixture), parser, state)

	return state, events, err
}

func TestCodexParserTextSnapshots(t *testing.T) {
	fixture := `{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"turn.started"}
{"type":"item.completed","item":{"id":"reasoning","type":"reasoning","text":"private reasoning"}}
{"type":"item.started","item":{"id":"answer","type":"agent_message","text":""}}
{"type":"item.updated","item":{"id":"answer","type":"agent_message","text":"Hello"}}
{"type":"item.updated","item":{"id":"answer","type":"agent_message","text":"Hello world"}}
{"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"Hello world"}}
{"type":"unknown.future.event","data":"ignored"}
{"type":"turn.completed"}
`

	state, events, err := parseFixture(t, codexAdapter{}.parser(), fixture)
	want := []Event{
		{Kind: SessionStarted, SessionID: testSession},
		{Kind: TextDelta, Text: "Hello", SessionID: testSession},
		{Kind: TextDelta, Text: " world", SessionID: testSession},
	}

	if err != nil || !state.complete || !reflect.DeepEqual(events, want) {
		t.Fatalf("unexpected stream: complete=%v events=%v err=%v", state.complete, events, err)
	}
}

func TestClaudeParserPartialAndCompleteBlocks(t *testing.T) {
	fixture := `{"type":"system","subtype":"init","session_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"stream_event","event":{"type":"message_start","message":{"id":"msg_first"}}}
{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}}
{"type":"assistant","uuid":"block-1","message":{"id":"msg_first","content":[{"type":"text","text":"Hello world"}]}}
{"type":"stream_event","event":{"type":"content_block_stop","index":0}}
{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use"}}}
{"type":"assistant","uuid":"block-2","message":{"id":"msg_first","content":[{"type":"tool_use"}]}}
{"type":"stream_event","event":{"type":"content_block_stop","index":1}}
{"type":"stream_event","event":{"type":"content_block_start","index":2,"content_block":{"type":"text","text":""}}}
{"type":"stream_event","event":{"type":"content_block_delta","index":2,"delta":{"type":"text_delta","text":"!"}}}
{"type":"assistant","uuid":"block-3","message":{"id":"msg_first","content":[{"type":"text","text":"!"}]}}
{"type":"stream_event","event":{"type":"content_block_stop","index":2}}
{"type":"assistant","uuid":"block-3","message":{"id":"msg_first","content":[{"type":"text","text":"!"}]}}
{"type":"stream_event","event":{"type":"message_stop"}}
{"type":"assistant","parent_tool_use_id":"child","uuid":"ignored","message":{"id":"msg_child","content":[{"type":"text","text":"private subagent"}]}}
{"type":"result","subtype":"success","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"Hello world!","is_error":false}
`

	state, events, err := parseFixture(t, claudeAdapter{}.parser(), fixture)
	want := []Event{
		{Kind: SessionStarted, SessionID: testSession},
		{Kind: TextDelta, Text: "Hello", SessionID: testSession},
		{Kind: TextDelta, Text: " world", SessionID: testSession},
		{Kind: TextDelta, Text: "!", SessionID: testSession},
	}

	if err != nil || !state.complete || !reflect.DeepEqual(events, want) {
		t.Fatalf("unexpected stream: complete=%v events=%v err=%v", state.complete, events, err)
	}
}

func TestClaudeParserWithoutPartialEvents(t *testing.T) {
	fixture := `{"type":"system","subtype":"init","session_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"assistant","uuid":"block-1","message":{"id":"same","content":[{"type":"text","text":"A"}]}}
{"type":"assistant","uuid":"block-2","message":{"id":"same","content":[{"type":"text","text":"B"}]}}
{"type":"result","subtype":"success","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"AB"}
`

	state, events, err := parseFixture(t, claudeAdapter{}.parser(), fixture)
	if err != nil || !state.complete || len(events) != 3 || events[1].Text != "A" || events[2].Text != "B" {
		t.Fatalf("unexpected stream: complete=%v events=%v err=%v", state.complete, events, err)
	}
}

func TestClaudeResultFallback(t *testing.T) {
	fixture := `{"type":"result","subtype":"success","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"Final"}`

	state, events, err := parseFixture(t, claudeAdapter{}.parser(), fixture)
	if err != nil || !state.complete || len(events) != 2 || events[1].Text != "Final" {
		t.Fatalf("unexpected stream: events=%v err=%v", events, err)
	}
}

func TestInvalidSessionAndMalformedOutput(t *testing.T) {
	state := &streamState{expectedSessionID: testSession}
	if err := state.start("660e8400-e29b-41d4-a716-446655440000"); !errors.Is(err, ErrInvalidStream) {
		t.Fatalf("accepted mismatched provider session: %v", err)
	}

	fixture := `secret-token-not-json`
	_, _, err := parseFixture(t, codexAdapter{}.parser(), fixture)
	if !errors.Is(err, ErrInvalidStream) || strings.Contains(err.Error(), fixture) {
		t.Fatalf("unexpected stream error: %v", err)
	}
}

func TestOutputLimits(t *testing.T) {
	state := &streamState{sessionID: testSession}
	if err := state.text(strings.Repeat("x", maxTextBytes+1)); !errors.Is(err, ErrOutputLimit) {
		t.Fatalf("unexpected text limit error: %v", err)
	}

	_, _, err := parseFixture(t, codexAdapter{}.parser(), strings.Repeat(" ", maxEventBytes+1))
	if !errors.Is(err, ErrOutputLimit) {
		t.Fatalf("unexpected line limit error: %v", err)
	}

	line := `{"type":"future.unknown"}` + strings.Repeat(" ", 1000) + "\n"
	_, _, err = parseFixture(t, codexAdapter{}.parser(), strings.Repeat(line, maxRunBytes/len(line)+1))
	if !errors.Is(err, ErrOutputLimit) {
		t.Fatalf("unexpected aggregate limit error: %v", err)
	}
}
