package agentcli

import (
	"strings"
	"testing"

	"gauas.local/clawen/internal/toolaction"
)

func TestCommandAction(t *testing.T) {
	cases := []struct {
		command string
		want    toolaction.Action
	}{
		{"/bin/bash -lc 'ls -la /private/token'", toolaction.ListFiles},
		{"/bin/bash -lc 'rg --files'", toolaction.ListFiles},
		{"/bin/bash -lc 'rg secret src'", toolaction.SearchCode},
		{"sed -n '1,120p' private-file", toolaction.ReadFile},
		{"head -n 8 secret", toolaction.ReadFile},
		{"/usr/bin/git status --short", toolaction.GitStatus},
		{"git diff -- private/file", toolaction.GitDiff},
		{"git log -1", toolaction.GitLog},
		{"go test ./...", toolaction.Test},
		{"npm run build", toolaction.Build},
		{"python3 -m pytest", toolaction.Test},
		{"pwd", toolaction.Terminal},
		{"sleep 5", toolaction.Wait},
		{"/bin/bash -lc 'sleep 5'", toolaction.Wait},
		{"/usr/bin/sleep 0.5s 1m", toolaction.Wait},
		{"Start-Sleep -Seconds 5", toolaction.Wait},
		{"powershell.exe -NoProfile -NonInteractive -Command \"Start-Sleep -Milliseconds 5000\"", toolaction.Wait},
		{`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -Command "Start-Sleep -Seconds 5"`, toolaction.Wait},
		{`"C:\Program Files\PowerShell\7\pwsh.exe" -Command "Start-Sleep 5"`, toolaction.Wait},
		{"sleep private-secret", toolaction.Generic},
		{"sleep 5; echo private-secret", toolaction.Generic},
		{"Start-Sleep -Seconds 5; cat private-secret", toolaction.Generic},
		{"pwsh -File private-secret", toolaction.Generic},
		{"pwsh -EncodedCommand private-secret", toolaction.Generic},
		{"pwsh -Command 'Start-Sleep 5; echo private-secret'", toolaction.Generic},
		{"echo 'git status'", toolaction.Terminal},
		{"python 'rg' 'git status'", toolaction.Generic},
		{"unknown 'go test'", toolaction.Generic},
		{"go run test", toolaction.Generic},
		{"git -c alias.status=secret status", toolaction.Generic},
		{"ls; test", toolaction.Generic},
		{"bash -lc 'ls && git status'", toolaction.Generic},
		{"sed -i 's/foo/bar/g' secret", toolaction.Generic},
		{"find . -delete", toolaction.Generic},
		{"find . -exec ls '{}' '+'", toolaction.Generic},
		{"bash -lc 'unterminated", toolaction.Generic},
		{"unknown " + strings.Repeat("x", maxClassifiedCommandBytes), toolaction.Generic},
	}
	for _, c := range cases {
		if got := commandAction(c.command); got != c.want {
			t.Errorf("classification %s, want %s", got, c.want)
		}
	}
}

func TestCompoundCommandSummary(t *testing.T) {
	cases := []struct {
		command string
		action  toolaction.Action
		preview string
	}{
		{"/bin/bash -lc 'cd /private-secret && rg private-secret src'", toolaction.SearchCode, "cd | rg"},
		{"cd /private-secret && ls -la && rg --files", toolaction.ListFiles, "cd | ls -la | rg --files"},
		{"cd /private-secret; git status --short; git diff -- private-secret", toolaction.Generic, "cd | git status --short | git diff"},
		{"cd /private-secret && go test ./...", toolaction.Test, "cd | go test ./..."},
		{"echo 'private-secret; rg' && cat private-secret", toolaction.Generic, "echo | cat"},
		{"sleep 5; echo private-secret", toolaction.Generic, "sleep 5 | echo"},
		{"cat private-secret | grep sk-protected", toolaction.Generic, ""},
		{"cd /private-secret || rg private-secret", toolaction.Generic, ""},
		{"cd /private-secret && cat $SECRET", toolaction.Generic, ""},
		{"ls & cat private-secret", toolaction.Generic, ""},
		{"ls; printenv", toolaction.Generic, ""},
		{"ls; cat private-secret/.env > token", toolaction.Generic, ""},
		{"find . -delete; ls", toolaction.Generic, ""},
		{"bash -lc 'ls; bash -lc \"cat private-secret\"'", toolaction.Generic, ""},
		{strings.Repeat("ls;", 9) + "ls", toolaction.Generic, ""},
	}
	for _, c := range cases {
		steps, action := compoundCommandMetadata(c.command)
		if got := strings.Join(steps, " | "); got != c.preview || action != c.action || commandAction(c.command) != c.action {
			t.Errorf("%q: %q / %q; want %q / %q", c.command, got, action, c.preview, c.action)
		}
	}
}

func TestCompoundDetailsRetainSafeSequence(t *testing.T) {
	command := "/bin/bash -lc 'cd /private-secret && rg sk-protected src'"
	start := codexToolDetails("command_execution", "", command, commandAction(command), ToolRunning, nil, nil, nil, nil, nil)
	exit := 1
	final := codexToolDetails("command_execution", "", "", toolaction.SearchCode, ToolFailed, &exit, nil, nil, nil, start)
	if !toolaction.ValidDetails(final) || strings.Join(final.CommandSteps, " | ") != "cd | rg" ||
		final.Command != "" || !final.CommandOmitted || final.ExitCode == nil || *final.ExitCode != 1 {
		t.Fatalf("compound evidence lost: %+v", final)
	}
	invalid := &toolaction.Details{Tool: "command_execution", CommandSteps: []string{"cd", "cat /private-secret"}}
	if toolaction.ValidDetails(invalid) {
		t.Fatal("untrusted command step accepted")
	}
}
