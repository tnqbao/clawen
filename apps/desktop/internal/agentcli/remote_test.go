package agentcli

import (
	"context"
	"errors"
	"fmt"
	"gauas.local/clawen/internal/workspacehost"
	"io"
	"os"
	"strings"
	"testing"
	"time"
)

const fixtureRemoteSession = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"

func fixtureTarget(t *testing.T, kind workspacehost.Kind) workspacehost.Target {
	t.Helper()
	p := workspacehost.Profile{ID: "0123456789abcdef0123456789abcdef", Name: "Fixture", Kind: kind, ProjectPath: "/fixture workspace"}
	if kind == workspacehost.SSH {
		p.Host, p.User, p.Port = "host.example", "dev", 22
	} else {
		p.Distribution = "Fixture"
	}
	target, err := workspacehost.NewTarget(p)
	if err != nil {
		t.Fatal(err)
	}
	return target
}
func TestRemoteRequestValidation(t *testing.T) {
	target := fixtureTarget(t, workspacehost.SSH)
	req := RemoteRequest{Request: Request{Provider: Codex, WorkingDirectory: target.ProjectPath(), Prompt: "private", SessionID: fixtureRemoteSession}}
	if err := validateRemoteRequest(target, req); !errors.Is(err, workspacehost.ErrResumeScope) {
		t.Fatalf("unbound resume admitted: %v", err)
	}
	req.ResumeScope = target.Scope()
	if err := validateRemoteRequest(target, req); err != nil {
		t.Fatal(err)
	}
	req.WorkingDirectory = "/foreign"
	if err := validateRemoteRequest(target, req); !errors.Is(err, ErrInvalidRequest) {
		t.Fatal("workspace mismatch admitted")
	}
	req.WorkingDirectory = target.ProjectPath()
	req.Model = "local-cache-model"
	if err := validateRemoteRequest(target, req); !errors.Is(err, ErrModelOptions) {
		t.Fatal("local model catalog leaked to remote")
	}
}
func TestRemoteTransportFixture(t *testing.T) {
	registry := NewRegistry()
	for _, kind := range []workspacehost.Kind{workspacehost.SSH, workspacehost.WSL} {
		t.Run(string(kind), func(t *testing.T) {
			target := fixtureTarget(t, kind)
			request := RemoteRequest{Request: Request{Provider: Codex, WorkingDirectory: target.ProjectPath(), Prompt: "fixture private prompt"}}
			executable, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			run, err := registry.prepareRemote(target, request, func(provider string, args []string) (workspacehost.Command, error) {
				if provider != "codex" || strings.Contains(strings.Join(args, " "), request.Prompt) || !strings.Contains(strings.Join(args, " "), "read-only") {
					t.Fatal("unsafe provider args")
				}
				return workspacehost.Command{Executable: executable, Args: []string{"-test.run=^TestRemoteProcessHelper$", "--", "run"}}, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			var received []Event
			if err := run(context.Background(), func(event Event) { received = append(received, event) }); err != nil {
				t.Fatal(err)
			}
			if len(received) != 3 || received[0].Kind != SessionStarted || received[1].Text != "fixture result" || received[2].Kind != Completed || received[2].Usage == nil || received[2].Usage.InputTokens == nil || *received[2].Usage.InputTokens != 10 || received[2].Usage.CacheReadInputTokens == nil || *received[2].Usage.CacheReadInputTokens != 4 {
				t.Fatalf("unexpected stream: %+v", received)
			}
		})
	}
}
func TestRemoteCancellationReportsUnconfirmed(t *testing.T) {
	target := fixtureTarget(t, workspacehost.SSH)
	request := RemoteRequest{Request: Request{Provider: Codex, WorkingDirectory: target.ProjectPath(), Prompt: "fixture"}}
	exe, _ := os.Executable()
	run, err := NewRegistry().prepareRemote(target, request, func(string, []string) (workspacehost.Command, error) {
		return workspacehost.Command{Executable: exe, Args: []string{"-test.run=^TestRemoteProcessHelper$", "--", "wait"}}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	timer := time.AfterFunc(5*time.Second, cancel)
	defer timer.Stop()
	err = run(ctx, func(event Event) {
		if event.Kind == SessionStarted {
			cancel()
		}
	})
	if !errors.Is(err, ErrRemoteStopUnconfirmed) {
		t.Fatalf("transport stop falsely confirmed: %v", err)
	}
}
func TestRemoteProcessHelper(t *testing.T) {
	args := os.Args
	if len(args) < 3 || args[len(args)-2] != "--" {
		return
	}
	fmt.Fprintf(os.Stdout, "{\"type\":\"thread.started\",\"thread_id\":\"%s\"}\n", fixtureRemoteSession)
	if args[len(args)-1] == "wait" {
		time.Sleep(30 * time.Second)
		os.Exit(2)
	}
	body, _ := io.ReadAll(os.Stdin)
	if string(body) != "fixture private prompt" {
		os.Exit(3)
	}
	fmt.Fprintln(os.Stdout, `{"type":"item.completed","item":{"id":"msg","type":"agent_message","text":"fixture result"}}`)
	fmt.Fprintln(os.Stdout, `{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":4,"output_tokens":2}}`)
	os.Exit(0)
}
