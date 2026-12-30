package agentcli

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"gauas.local/clawen/internal/toolaction"
)

func lastToolDetails(t *testing.T, events []Event) map[string]*toolaction.Details {
	t.Helper()
	got := make(map[string]*toolaction.Details)
	for _, event := range events {
		if event.Kind != ToolActivity {
			continue
		}
		if !toolaction.ValidDetails(event.ToolDetails) {
			t.Fatal("invalid detail crossed provider boundary")
		}
		encoded, err := json.Marshal(event)
		if err != nil || strings.Contains(string(encoded), "private-secret") ||
			strings.Contains(string(encoded), "sk-protected") || strings.Contains(string(encoded), "password=") {
			t.Fatal("raw provider payload leaked")
		}
		got[event.ToolID] = event.ToolDetails
	}
	return got
}

func TestCodexToolDetailsSafeEvidence(t *testing.T) {
	fixture := `{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"item.started","item":{"id":"private-secret-wait","type":"tool_call","name":"clock.wait","arguments":{"seconds":5,"token":"sk-protected"}}}
{"type":"item.completed","item":{"id":"private-secret-wait","type":"tool_call","status":"completed","result":{"token":"sk-protected"}}}
{"type":"item.started","item":{"id":"build","type":"command_execution","command":"/bin/bash -lc 'go test ./... -run private-secret'"}}
{"type":"item.updated","item":{"id":"build","type":"command_execution","aggregated_output":"ok  private-secret  0.123s\nPASS\npassword=sk-protected\n"}}
{"type":"item.completed","item":{"id":"build","type":"command_execution","status":"completed","exit_code":0}}
{"type":"item.started","item":{"id":"read","type":"command_execution","command":"cat /private-secret/.env"}}
{"type":"item.completed","item":{"id":"read","type":"command_execution","aggregated_output":"password=sk-protected\n","status":"completed","exit_code":0}}
{"type":"item.completed","item":{"id":"error","type":"command_execution","command":"git status --short","aggregated_output":" M private-secret\nprivate-secret: Permission denied\n","status":"failed","exit_code":1}}
{"type":"item.completed","item":{"id":"unsafe","type":"command_execution","command":"printenv; echo sk-protected","status":"completed","aggregated_output":"password=sk-protected","exit_code":0}}
{"type":"item.completed","item":{"id":"mcp","type":"mcp_tool_call","tool":"private-secret/tool","arguments":{"password":"sk-protected"},"aggregated_output":"sk-protected","status":"completed"}}
{"type":"item.completed","item":{"id":"generic","type":"tool_call","name":"private-secret","arguments":{"password":"sk-protected"},"status":"completed"}}
{"type":"item.completed","item":{"id":"change","type":"file_change","changes":[{"path":"private-secret","diff":"sk-protected"}],"status":"completed"}}
{"type":"item.started","item":{"id":"shell","type":"tool_call","name":"exec_command","arguments":{"cmd":"sleep 5","env":{"password":"sk-protected"}}}}
{"type":"item.completed","item":{"id":"shell","type":"tool_call","status":"completed","aggregated_output":"","exit_code":0}}
{"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"Safe answer"}}
{"type":"turn.completed"}
`
	state, events, err := parseFixture(t, codexAdapter{}.parser(), fixture)
	if err != nil || !state.complete {
		t.Fatalf("parse: %v", err)
	}
	d := lastToolDetails(t, events)
	if len(d) != 9 {
		t.Fatalf("expected nine tools, got %d", len(d))
	}
	wait := d["tool-1"]
	if wait.Tool != "clock.wait" || wait.WaitSeconds == nil || *wait.WaitSeconds != 5 || !wait.OutputOmitted {
		t.Fatalf("named wait detail missing: %+v", wait)
	}
	build := d["tool-2"]
	if build.Command != "go test ./..." || !build.CommandOmitted || build.ExitCode == nil || *build.ExitCode != 0 ||
		len(build.OutputPreview) != 2 || build.OutputPreview[0] != "ok [package omitted] 0.123s" ||
		build.OutputPreview[1] != "PASS" || build.OutputLines == nil || *build.OutputLines != 3 || !build.OutputOmitted {
		t.Fatalf("command evidence lost: %+v", build)
	}
	read := d["tool-3"]
	if read.Command != "cat" || !read.CommandOmitted || len(read.OutputPreview) != 0 ||
		read.OutputLines == nil || *read.OutputLines != 1 || !read.OutputOmitted {
		t.Fatalf("read privacy/metadata incorrect: %+v", read)
	}
	failed := d["tool-4"]
	if failed.Failure != "exit" || failed.ExitCode == nil || *failed.ExitCode != 1 ||
		len(failed.OutputPreview) != 2 || failed.OutputPreview[0] != " M [path omitted]" || failed.OutputPreview[1] != "Permission denied" {
		t.Fatalf("failed command not explained: %+v", failed)
	}
	if d["tool-5"].Command != "" || !d["tool-5"].CommandOmitted || len(d["tool-5"].OutputPreview) != 0 {
		t.Fatal("unsupported compound command exposed")
	}
	for _, id := range []string{"tool-6", "tool-7"} {
		if d[id].OutputBytes != nil || len(d[id].OutputPreview) != 0 || !d[id].OutputOmitted {
			t.Fatal("arbitrary payload was exposed")
		}
	}
	if d["tool-8"].ResultCount == nil || *d["tool-8"].ResultCount != 1 {
		t.Fatal("file change count missing")
	}
	if d["tool-9"].Tool != "exec_command" || d["tool-9"].Command != "sleep 5" || d["tool-9"].OutputBytes == nil || *d["tool-9"].OutputBytes != 0 {
		t.Fatalf("structured shell wait evidence missing: %+v", d["tool-9"])
	}
}

func TestClaudeReadSearchResultMetadata(t *testing.T) {
	fixture := `{"type":"system","subtype":"init","session_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"assistant","message":{"id":"read","content":[{"type":"tool_use","id":"private-secret-id","name":"Read","input":{"file_path":"private-secret/.env"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"private-secret-id","content":"password=sk-protected\n"}]}}
{"type":"assistant","message":{"id":"search","content":[{"type":"tool_use","id":"search-id","name":"Grep","input":{"pattern":"private-secret"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"search-id","is_error":true,"content":[{"type":"text","text":"private-secret\nsk-protected"}]}]}}
{"type":"assistant","message":{"id":"answer","content":[{"type":"text","text":"Done"}]}}
{"type":"result","subtype":"success","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"Done"}
`
	_, events, err := parseFixture(t, claudeAdapter{}.parser(), fixture)
	if err != nil {
		t.Fatal(err)
	}
	d := lastToolDetails(t, events)
	if d["tool-1"].Tool != "Read" || d["tool-1"].OutputLines == nil || *d["tool-1"].OutputLines != 1 ||
		!d["tool-1"].OutputOmitted || len(d["tool-1"].OutputPreview) != 0 {
		t.Fatal("read metadata missing")
	}
	if d["tool-2"].Tool != "Grep" || d["tool-2"].OutputLines == nil || *d["tool-2"].OutputLines != 2 ||
		d["tool-2"].Failure != "provider" || len(d["tool-2"].OutputPreview) != 0 {
		t.Fatal("search failure metadata missing")
	}
}

// Codex v0.180.0 exec emits generic attempts as {type:"tool_call",tool:"..."}.
// See exec/src/exec_events.rs and event_processor_with_jsonl_output.rs at
// https://github.com/openai/codex/tree/rust-v0.180.0/codex-rs/exec/src.
// Synthetic fixtures only; never read provider transcripts for classification.
func TestCodexGenericBuiltinToolNames(t *testing.T) {
	fixture := `{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}
{"type":"item.started","item":{"id":"code-mode","type":"tool_call","tool":"exec"}}
{"type":"item.completed","item":{"id":"code-mode","type":"tool_call","tool":"exec"}}
{"type":"item.completed","item":{"id":"search","type":"tool_call","tool":"tool_search"}}
{"type":"item.completed","item":{"id":"plan","type":"tool_call","tool":"update_plan"}}
{"type":"item.completed","item":{"id":"stdin","type":"tool_call","tool":"write_stdin","arguments":{"chars":"private-secret","session_id":"sk-protected"}}}
{"type":"item.completed","item":{"id":"shell","type":"tool_call","tool":"local_shell"}}
{"type":"item.completed","item":{"id":"view","type":"tool_call","tool":"view_image","arguments":{"path":"/private-secret"}}}
{"type":"item.completed","item":{"id":"patch","type":"tool_call","tool":"apply_patch","arguments":{"patch":"private-secret"},"status":"failed"}}
{"type":"item.completed","item":{"id":"image","type":"tool_call","tool":"image_generation"}}
{"type":"item.completed","item":{"id":"unknown","type":"tool_call","tool":"private-secret.exec","command":"cat /private-secret","aggregated_output":"sk-protected"}}
{"type":"item.completed","item":{"id":"conflicting","type":"tool_call","tool":"local_shell","name":"private-secret","command":"sleep 5"}}
{"type":"item.completed","item":{"id":"answer","type":"agent_message","text":"Done"}}
{"type":"turn.completed"}
`
	state, events, err := parseFixture(t, codexAdapter{}.parser(), fixture)
	if err != nil || !state.complete {
		t.Fatalf("parse: %v", err)
	}

	names := []string{"exec", "tool_search", "update_plan", "write_stdin", "local_shell", "view_image", "apply_patch", "image_generation", "tool_call", "tool_call"}
	actions := []toolaction.Action{toolaction.Generic, toolaction.Generic, toolaction.Generic, toolaction.Terminal, toolaction.Terminal, toolaction.ReadFile, toolaction.EditFile, toolaction.Generic, toolaction.Generic, toolaction.Generic}
	details := lastToolDetails(t, events)
	if len(details) != len(names) {
		t.Fatalf("unexpected detail count: %d", len(details))
	}

	for i, name := range names {
		id := fmt.Sprintf("tool-%d", i+1)
		d := details[id]
		if d.Tool != name || d.Command != "" || d.ExitCode != nil || d.OutputBytes != nil || len(d.OutputPreview) != 0 {
			t.Fatalf("tool detail should include name only: %s %+v", id, d)
		}

		for _, event := range events {
			if event.Kind == ToolActivity && event.ToolID == id && event.ToolAction != actions[i] {
				t.Fatalf("%s action %q, want %q", id, event.ToolAction, actions[i])
			}
		}
	}
}
