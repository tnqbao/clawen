package agentcli

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Unit fixtures must never fall back to a real installed provider. Each test
// opts in explicitly to synthetic PATH or desktop-package lookup.
func newTestRegistry() *Registry {
	registry := NewRegistry()
	registry.lookPath = func(string) (string, error) { return "", exec.ErrNotFound }
	registry.lookupPackage = func(ProviderID) (string, error) { return "", exec.ErrNotFound }
	return registry
}

func TestProviderDetection(t *testing.T) {
	path := filepath.Join(t.TempDir(), "codex")
	if err := os.WriteFile(path, nil, 0700); err != nil {
		t.Fatal(err)
	}

	registry := newTestRegistry()
	registry.lookPath = func(name string) (string, error) {
		if name == "codex" {
			return path, nil
		}

		return "", exec.ErrNotFound
	}

	want := []Provider{
		{ID: Codex, Name: "Codex", Executable: "codex", Installed: true, Enabled: true, AuthStatus: AuthNotChecked},
		{ID: Claude, Name: "Claude Code", Executable: "claude", Enabled: true, AuthStatus: AuthNotChecked},
	}

	if got := registry.Providers(); !reflect.DeepEqual(got, want) {
		t.Fatalf("providers=%v want=%v", got, want)
	}
}

func TestValidation(t *testing.T) {
	registry := newTestRegistry()
	valid := Request{Provider: Codex, Prompt: "hello", WorkingDirectory: t.TempDir()}

	cases := []struct {
		name string
		req  Request
		want error
	}{
		{"not installed", valid, ErrProviderNotInstalled},
		{"empty prompt", Request{Provider: Codex, WorkingDirectory: valid.WorkingDirectory}, ErrInvalidRequest},
		{"relative directory", Request{Provider: Codex, Prompt: "hi", WorkingDirectory: "relative"}, ErrInvalidRequest},
		{"unknown provider", Request{Provider: "unknown", Prompt: "hi", WorkingDirectory: valid.WorkingDirectory}, ErrInvalidRequest},
		{"option injection", Request{Provider: Codex, Prompt: "hi", WorkingDirectory: valid.WorkingDirectory, SessionID: "--last"}, ErrInvalidRequest},
		{"prompt limit", Request{Provider: Codex, Prompt: strings.Repeat("a", maxPromptBytes+1), WorkingDirectory: valid.WorkingDirectory}, ErrInvalidRequest},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var events []Event
			err := registry.Run(context.Background(), tc.req, func(e Event) { events = append(events, e) })
			if !errors.Is(err, tc.want) || len(events) != 1 || events[0].Kind != Failed {
				t.Fatalf("events=%v err=%v want=%v", events, err, tc.want)
			}
		})
	}
}

func fakeRegistry(t *testing.T, provider ProviderID, script string) *Registry {
	t.Helper()

	if runtime.GOOS == "windows" {
		t.Skip("POSIX subprocess fixture")
	}

	executable := filepath.Join(t.TempDir(), string(provider))
	if err := os.WriteFile(executable, []byte("#!/bin/sh\nset -eu\n"+script), 0700); err != nil {
		t.Fatal(err)
	}

	registry := newTestRegistry()
	registry.lookPath = func(name string) (string, error) {
		if name == string(provider) {
			return executable, nil
		}

		return "", exec.ErrNotFound
	}

	return registry
}

func TestRunCodexResumeAndPromptStdin(t *testing.T) {
	script := `
args="$*"
case "$args" in
  *"read-only"*"never"*"exec --color never resume"*"--json"*"550e8400-e29b-41d4-a716-446655440000 -"*) ;;
  *) exit 8 ;;
esac
test -f expected.cwd
test "$(cat)" = '--this-is-a-prompt $(touch unsafe)'
case "$args" in *this-is-a-prompt*) exit 9;; esac
printf '%s\n' '{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}'
printf '%s\n' '{"type":"item.completed","item":{"id":"item","type":"agent_message","text":"answer"}}'
printf '%s\n' '{"type":"turn.completed"}'
`

	registry := fakeRegistry(t, Codex, script)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "expected.cwd"), nil, 0600); err != nil {
		t.Fatal(err)
	}

	var events []Event
	err := registry.Run(context.Background(), Request{
		Provider: Codex, Prompt: "--this-is-a-prompt $(touch unsafe)",
		WorkingDirectory: dir, SessionID: testSession,
	}, func(e Event) { events = append(events, e) })
	want := []Event{
		{Kind: SessionStarted, SessionID: testSession},
		{Kind: TextDelta, Text: "answer", SessionID: testSession},
		{Kind: Completed, SessionID: testSession},
	}

	if err != nil || !reflect.DeepEqual(events, want) {
		t.Fatalf("events=%v err=%v", events, err)
	}

	if _, err := os.Stat(filepath.Join(dir, "unsafe")); !os.IsNotExist(err) {
		t.Fatal("prompt was not passed as plain data")
	}
}

func TestRunClaudeRestrictedFlags(t *testing.T) {
	script := `
case "$*" in
  *"--print"*"stream-json"*"--restricted"*"--permission-mode plan"*"--permission-prompts none"*"--tools Read,Grep,Glob"*"--disallowedTools mcp__*"*"--resume 550e8400-e29b-41d4-a716-446655440000"*) ;;
  *) exit 8 ;;
esac
test "$(cat)" = 'hello'
printf '%s\n' '{"type":"result","subtype":"success","session_id":"550e8400-e29b-41d4-a716-446655440000","result":"answer"}'
`

	registry := fakeRegistry(t, Claude, script)
	var events []Event
	err := registry.Run(context.Background(), Request{
		Provider: Claude, Prompt: "hello", WorkingDirectory: t.TempDir(), SessionID: testSession,
	}, func(e Event) { events = append(events, e) })

	if err != nil || len(events) != 3 || events[1].Text != "answer" || events[2].Kind != Completed {
		t.Fatalf("events=%v err=%v", events, err)
	}
}

func TestRunProcessFailureAndIncompleteStream(t *testing.T) {
	cases := []struct {
		name   string
		script string
		want   error
	}{
		{"non-zero", `printf '%s\n' 'secret-token' >&2; exit 7`, ErrRunFailed},
		{"bad option", `printf '%s\n' "error: unexpected argument 'secret-token'" >&2; exit 2`, ErrCLIArguments},
		{"permission", `printf '%s\n' "Permission denied: secret-token" >&2; exit 1`, ErrCLITrust},
		{"auth", `printf '%s\n' '{"type":"turn.failed","error":{"message":"401 Unauthorized secret-token"}}'; exit 1`, ErrCLIAuth},
		{"quota", `printf '%s\n' '{"type":"error","message":"Usage limit reached secret-token"}'; exit 1`, ErrCLIQuota},
		{"workspace credits event", `printf '%s\n' '{"type":"turn.failed","error":{"message":"Your workspace is out of credits. Add credits to continue. secret-token"}}'; exit 1`, ErrCLIQuota},
		{"workspace credits stderr", `printf '%s\n' 'Your workspace is out of credits. Add credits to continue. secret-token' >&2; exit 1`, ErrCLIQuota},
		{"network", `printf '%s\n' "Connection refused: secret-token" >&2; exit 1`, ErrCLINetwork},
		{"no terminal event", `printf '%s\n' '{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}'`, ErrInvalidStream},
		{"turn failed", `printf '%s\n' '{"type":"turn.failed","error":{"message":"secret-token"}}'`, ErrRunFailed},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			registry := fakeRegistry(t, Codex, tc.script)

			var events []Event
			err := registry.Run(context.Background(), Request{
				Provider: Codex, Prompt: "hello", WorkingDirectory: t.TempDir(),
			}, func(e Event) { events = append(events, e) })

			if !errors.Is(err, tc.want) || strings.Contains(err.Error(), "secret-token") ||
				len(events) == 0 || events[len(events)-1].Kind != Failed ||
				strings.Contains(events[len(events)-1].Text, "secret-token") {
				t.Fatalf("events=%v err=%v want=%v", events, err, tc.want)
			}
		})
	}
}

func TestCancelRunningCommand(t *testing.T) {
	registry := fakeRegistry(t, Codex, `
printf '%s\n' '{"type":"thread.started","thread_id":"550e8400-e29b-41d4-a716-446655440000"}'
sleep 30 &
wait
`)
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()

	start := time.Now()
	var events []Event
	err := registry.Run(ctx, Request{
		Provider: Codex, Prompt: "hello", WorkingDirectory: t.TempDir(),
	}, func(e Event) { events = append(events, e) })

	if !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > 3*time.Second {
		t.Fatalf("cancellation duration=%s err=%v", time.Since(start), err)
	}

	if len(events) != 2 || events[0].Kind != SessionStarted || events[1].Kind != Failed {
		t.Fatalf("events=%v", events)
	}
}
