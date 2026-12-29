package workspacehost

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestRemoteProtectedPathsRejectedWithoutExecution(t *testing.T) {
	for _, path := range []string{"/home/dev/.ssh", "/srv/Secrets/work", "/mnt/c/Users/user/AppData/project", "/work/keyrings", "/work/credentials/data", "/work/hidden\\.config/data"} {
		p := remoteFixture(SSH)
		p.ProjectPath = path
		if _, err := NewTarget(p); !errors.Is(err, ErrExecutionHost) {
			t.Fatalf("target accepted %q", path)
		}
		if _, err := probeArgs(p); !errors.Is(err, ErrProfile) {
			t.Fatalf("probe accepted %q", path)
		}
		store, err := Open(filepath.Join(t.TempDir(), "hosts.json"))
		if err != nil {
			t.Fatal(err)
		}
		p.ID = ""
		if _, err := store.Save(p); !errors.Is(err, ErrProfile) {
			t.Fatalf("save accepted %q", path)
		}
	}
	pWSL := remoteFixture(WSL)
	pWSL.ProjectPath = "/mnt/c/Users/project"
	if _, err := NewTarget(pWSL); !errors.Is(err, ErrExecutionHost) {
		t.Fatal("Windows drive admitted as WSL target")
	}
	if _, err := probeArgs(pWSL); !errors.Is(err, ErrProfile) {
		t.Fatal("Windows drive admitted as WSL probe")
	}
	// Existing profiles are readable and removable; an unsafe saved entry may
	// not prevent the user from accessing other profiles.
	p := remoteFixture(SSH)
	p.ProjectPath = "/home/dev/.ssh"
	path := filepath.Join(t.TempDir(), "hosts.json")
	data, err := json.Marshal(document{Version: storeVersion, Profiles: []Profile{p}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := store.Get(p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewTarget(saved); !errors.Is(err, ErrExecutionHost) {
		t.Fatal("legacy protected profile executable")
	}
}

func TestRemotePOSIXPhysicalAndProviderGuard(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("native POSIX shell fixture; no WSL invocation")
	}
	for _, helper := range []string{"/bin/sh", "/usr/bin/timeout", "/usr/bin/readlink"} {
		if _, err := os.Stat(helper); err != nil {
			t.Skip("Linux fixture tools unavailable")
		}
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(root, "project")
	bin := filepath.Join(root, "bin")
	for _, dir := range []string{project, bin} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	alias := filepath.Join(root, "alias")
	if err := os.Symlink(project, alias); err != nil {
		t.Fatal(err)
	}
	executable := filepath.Join(bin, "fixture-provider")
	if err := os.WriteFile(executable, []byte("#!/bin/sh\nprintf 'fixture:%s' \"$1\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(executable, filepath.Join(bin, "codex")); err != nil {
		t.Fatal(err)
	}
	run := func(script, path, kind string, args ...string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, remoteShell, append([]string{"-c", script, "clawen", path, kind}, args...)...)
		cmd.Env = []string{"PATH=" + bin + ":/usr/bin:/bin", "WSL_INTEROP=/synthetic-interoperability"}
		output, err := cmd.Output()
		return string(output), err
	}
	if _, err := run(remoteWorkspaceGuard, project, "ssh"); err != nil {
		t.Fatalf("canonical directory rejected: %v", err)
	}
	if _, err := run(remoteWorkspaceGuard, alias, "ssh"); err == nil {
		t.Fatal("symlink directory accepted")
	}
	if _, err := run(launchScript, alias, "ssh", "1s", "--kill-after=1s", "codex", "literal"); err == nil {
		t.Fatal("symlink accepted on provider launch")
	}
	if output, err := run(launchScript, project, "ssh", "1s", "--kill-after=1s", "codex", "literal"); err != nil || output != "fixture:literal" {
		t.Fatalf("canonical provider fixture failed: %q %v", output, err)
	}
	if output, err := run(discoveryScript, project, "ssh"); err != nil || !strings.Contains(output, "codex=1\n") {
		t.Fatalf("canonical discovery fixture failed: %q %v", output, err)
	}
	if _, err := run(discoveryScript, project, "wsl"); err == nil {
		t.Fatal("WSL interop environment accepted")
	}
	if _, err := run(remoteWorkspaceGuard+"\nsame_linux_filesystem /mnt/c/Windows/System32/cmd.exe", project, "ssh"); err == nil {
		t.Fatal("Windows mount accepted")
	}
}

// Noninteractive remote shells commonly omit user-local Node installations.
// Detection and provider launch must use the same bounded PATH discovery.
func TestRemoteSSHUserLocalProvider(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("native POSIX shell fixture")
	}
	for _, helper := range []string{"/bin/sh", "/usr/bin/timeout", "/usr/bin/readlink"} {
		if _, err := os.Stat(helper); err != nil {
			t.Skip("Linux fixture tools unavailable")
		}
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(root, "home", ".local", "node", "bin")
	if err := os.MkdirAll(bin, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "codex"), []byte("#!/bin/sh\nprintf 'local-provider:%s' \"$1\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	run := func(script string, args ...string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()

		cmd := exec.CommandContext(ctx, remoteShell, append([]string{"-c", script, "clawen", root, "ssh"}, args...)...)
		cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + filepath.Join(root, "home")}
		output, err := cmd.Output()
		return string(output), err
	}
	if output, err := run(discoveryScript); err != nil || !strings.Contains(output, "codex=1\n") {
		t.Fatalf("user-local provider discovery failed: %q %v", output, err)
	}
	if output, err := run(launchScript, "1s", "--kill-after=1s", "codex", "literal"); err != nil || output != "local-provider:literal" {
		t.Fatalf("user-local provider launch failed: %q %v", output, err)
	}
}
