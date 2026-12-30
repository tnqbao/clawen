package agentcli

import (
	"encoding/json"
	"reflect"
	"testing"

	"gauas.local/clawen/internal/tokenusage"
)

func TestTerminalUsage(t *testing.T) {
	count := func(n int64) *int64 { return &n }
	cases := []struct {
		name     string
		provider ProviderID
		raw      string
		want     *tokenusage.Totals
	}{
		{"codex", Codex, `{"input_tokens":500,"cached_input_tokens":200,"output_tokens":0,"unexpected":"secret"}`, &tokenusage.Totals{InputTokens: count(500), CacheReadInputTokens: count(200), OutputTokens: count(0), InputIncludesCache: true}},
		{"claude", Claude, `{"input_tokens":5,"output_tokens":31,"cache_read_input_tokens":200,"cache_creation_input_tokens":10,"total_cost_usd":42}`, &tokenusage.Totals{InputTokens: count(5), CacheReadInputTokens: count(200), CacheWriteInputTokens: count(10), OutputTokens: count(31)}},
		{"partial", Codex, `{"output_tokens":0,"input_tokens":null}`, &tokenusage.Totals{OutputTokens: count(0), InputIncludesCache: true}},
		{"none", Codex, `{}`, nil},
		{"null", Claude, `null`, nil},
		{"malformed", Codex, `{"input_tokens":"123"}`, nil},
		{"negative", Claude, `{"input_tokens":-1}`, nil},
		{"fraction", Claude, `{"output_tokens":1.5}`, nil},
		{"unsafe-js", Codex, `{"output_tokens":9007199254740992}`, nil},
		{"impossible-cache", Codex, `{"input_tokens":1,"cached_input_tokens":2}`, nil},
		{"wrong-provider-cache", Codex, `{"cache_creation_input_tokens":10}`, nil},
		{"unsupported", ProviderID("other"), `{"input_tokens":10}`, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := terminalUsage(json.RawMessage(tc.raw), tc.provider)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("unexpected usage: %+v", got)
			}
		})
	}
}

func TestTerminalUsageCapturedOnce(t *testing.T) {
	codex := `{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"turn.started","usage":{"input_tokens":800}}
{"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"hello"}}
{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":10}}
{"type":"turn.completed","usage":{"input_tokens":999}}
`
	claude := `{"type":"system","subtype":"init","session_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"assistant","uuid":"block","message":{"id":"foo","content":[{"type":"text","text":"hello"}],"usage":{"input_tokens":800}}}
{"type":"result","subtype":"success","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"hello","usage":{"input_tokens":100,"cache_read_input_tokens":40,"output_tokens":10}}
{"type":"result","subtype":"success","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"hello","usage":{"input_tokens":999}}
`
	for _, tc := range []struct {
		name    string
		parser  eventParser
		fixture string
	}{
		{"codex", codexAdapter{}.parser(), codex},
		{"claude", claudeAdapter{}.parser(), claude},
	} {
		t.Run(tc.name, func(t *testing.T) {
			state, _, err := parseFixture(t, tc.parser, tc.fixture)
			if err != nil || !state.complete {
				t.Fatalf("fixture did not complete: %v", err)
			}
			event := state.completedEvent()
			if event.Kind != Completed || event.SessionID != testSession || !event.Usage.Valid() || *event.Usage.InputTokens != 100 || *event.Usage.CacheReadInputTokens != 40 || *event.Usage.OutputTokens != 10 {
				t.Fatalf("wrong completion: %+v", event)
			}
		})
	}
}

func TestTerminalUsageIgnoredOnFailure(t *testing.T) {
	state, _, err := parseFixture(t, claudeAdapter{}.parser(), `{"type":"result","subtype":"error","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"error","is_error":true,"usage":{"input_tokens":123}}`)
	if err != nil || !state.rejected || state.usage != nil {
		t.Fatalf("failed summary must not be captured: %v", err)
	}
}
