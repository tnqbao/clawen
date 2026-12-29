package agentcli

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func TestKnownNodeLauncherUsesPackageInterpreterWithoutShellPATH(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("POSIX native Node fixture")
	}

	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node CLI not installed")
	}

	prefix := t.TempDir()
	nodePath := filepath.Join(prefix, "bin", "node")
	launcher := filepath.Join(prefix, "lib", filepath.FromSlash(nodeLauncherRelativePath(Codex)))

	for _, directory := range []string{filepath.Dir(nodePath), filepath.Dir(launcher)} {
		if err := os.MkdirAll(directory, 0700); err != nil {
			t.Fatal(err)
		}
	}

	if err := os.Symlink(node, nodePath); err != nil {
		t.Fatal(err)
	}

	script := `#!/usr/bin/env node
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => prompt += chunk);
process.stdin.on('end', () => {
  if (prompt !== '--test $(touch unsafe)' || !process.argv.includes('--sandbox')) process.exit(1);
  console.log(JSON.stringify({type: 'thread.started', thread_id: '550e8400-e29b-41d4-a716-446655440000'}));
  console.log(JSON.stringify({type: 'item.completed', item: {id: 'item', type: 'agent_message', text: 'fixture'}}));
  console.log(JSON.stringify({type: 'turn.completed'}));
});
`
	if err := os.WriteFile(launcher, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}

	// The application's GUI PATH has neither the CLI nor Node; package-local
	// interpreter discovery still works and uses stdin for the prompt.
	t.Setenv("PATH", t.TempDir())
	r := newTestRegistry()
	setting, err := r.Configure(ProviderConfig{ID: Codex, Enabled: true, ExecutablePath: launcher})
	if err != nil || !setting.Installed || setting.Source != SourceCustom {
		t.Fatalf("provider setting: %+v, %v", setting, err)
	}

	workspace := t.TempDir()
	var events []Event

	err = r.Run(context.Background(), Request{
		Provider: Codex, Prompt: "--test $(touch unsafe)", WorkingDirectory: workspace,
	}, func(e Event) { events = append(events, e) })
	if err != nil || len(events) != 3 || events[1].Text != "fixture" || events[2].Kind != Completed {
		t.Fatalf("Node fixture: %+v, %v", events, err)
	}

	if _, err := os.Stat(filepath.Join(workspace, "unsafe")); !os.IsNotExist(err) {
		t.Fatal("prompt executed as shell syntax")
	}

	if err := os.Remove(nodePath); err != nil {
		t.Fatal(err)
	}

	if r.ListSettings()[0].Installed {
		t.Fatal("launcher without native Node is unavailable")
	}

	if _, err := r.Prepare(Request{Provider: Codex, Prompt: "test", WorkingDirectory: workspace}); !errors.Is(err, ErrProviderNotInstalled) {
		t.Fatalf("accepted launcher without interpreter: %v", err)
	}
}

func TestNodeDiscoveryRejectsNonNativeInterpreter(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("POSIX interpreter fixture")
	}

	parent := t.TempDir()
	launcher := filepath.Join(parent, filepath.FromSlash(nodeLauncherRelativePath(Codex)))
	node := filepath.Join(parent, "node")

	if err := os.WriteFile(node, []byte("#!/bin/sh\nexit 0\n"), 0700); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", t.TempDir())
	if _, err := discoverNode(launcher); !errors.Is(err, ErrProviderNotInstalled) {
		t.Fatalf("non-native interpreter accepted: %v", err)
	}
}
