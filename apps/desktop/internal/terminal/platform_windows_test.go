//go:build windows

package terminal

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestWindowsShellPriority(t *testing.T) {
	base := t.TempDir()
	programFiles := filepath.Join(base, "Program Files")
	windows := filepath.Join(base, "Windows")
	t.Setenv("ProgramFiles", programFiles)
	t.Setenv("SystemRoot", windows)
	t.Setenv("PATH", "")
	t.Setenv("ProgramFiles(x86)", "")
	t.Setenv("LocalAppData", "")

	candidates := []shellSpec{
		{path: filepath.Join(windows, "System32", "cmd.exe"), args: []string{"/D"}, name: "Command Prompt"},
		{path: filepath.Join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), args: []string{"-NoLogo", "-NoProfile"}, name: "Windows PowerShell"},
		{path: filepath.Join(programFiles, "PowerShell", "7", "pwsh.exe"), args: []string{"-NoLogo", "-NoProfile"}, name: "PowerShell"},
		{path: filepath.Join(programFiles, "Git", "bin", "bash.exe"), args: []string{"--noprofile", "--norc", "-i"}, name: "Git Bash"},
	}

	for _, candidate := range candidates {
		if err := os.MkdirAll(filepath.Dir(candidate.path), 0700); err != nil {
			t.Fatal(err)
		}

		if err := os.WriteFile(candidate.path, []byte{0}, 0600); err != nil {
			t.Fatal(err)
		}

		if candidate.name == "Git Bash" {
			ls := filepath.Join(programFiles, "Git", "usr", "bin", "ls.exe")
			if err := os.MkdirAll(filepath.Dir(ls), 0700); err != nil {
				t.Fatal(err)
			}

			if err := os.WriteFile(ls, []byte{0}, 0600); err != nil {
				t.Fatal(err)
			}
		}

		shell, err := defaultShell()
		if err != nil || shell.path != candidate.path || shell.name != candidate.name ||
			strings.Join(shell.args, " ") != strings.Join(candidate.args, " ") {
			t.Fatalf("shell = %+v, %v; want %+v", shell, err, candidate)
		}
	}
}

func TestWindowsInteractiveTerminal(t *testing.T) {
	shell, err := defaultShell()
	if err != nil {
		t.Fatal(err)
	}

	if shell.name == "Command Prompt" {
		t.Skip("No installed Git Bash or PowerShell")
	}

	events := newRecorder()
	manager := NewManager(events.emit)
	t.Cleanup(func() {
		if err := manager.Shutdown(); err != nil {
			t.Error(err)
		}
	})
	session := openTestShell(t, manager)
	if session.Shell != shell.name {
		t.Fatalf("reported shell = %q, want %q", session.Shell, shell.name)
	}

	if err := os.WriteFile(filepath.Join(session.CWD, "clawen-fixture.txt"), nil, 0600); err != nil {
		t.Fatal(err)
	}

	// Do not match the echoed command: the proof marker is constructed by
	// the native shell and is emitted only when the command executes.
	events.wait(t, func() bool {
		output := events.output[session.ID]
		if shell.name == "Git Bash" {
			return strings.Contains(output, "$")
		}

		return strings.Contains(output, "PS ") && strings.Contains(output, ">")
	})

	command := "ls; Write-Host ('TERM_COLOR_'+'READY') -ForegroundColor Green\r"
	if shell.name == "Git Bash" {
		command = "ls -l; printf '\\033[32mTERM_COLOR_%s\\033[0m\\n' READY\r"
	}

	writeTestInput(t, manager, session.ID, command)
	color := regexp.MustCompile("\\x1b\\[[0-9;]*m")
	events.wait(t, func() bool {
		output := events.output[session.ID]
		return strings.Contains(output, "clawen-fixture.txt") &&
			strings.Contains(output, "TERM_COLOR_READY") && color.MatchString(output)
	})

	writeTestInput(t, manager, session.ID, "exit 7\r")
	events.wait(t, func() bool {
		_, exited := events.exits[session.ID]
		return exited
	})

	events.mu.Lock()
	defer events.mu.Unlock()
	if code := events.exits[session.ID]; code != 7 {
		t.Fatalf("exit = %d, want 7", code)
	}
}
