package agentcli

import (
	"encoding/json"
	"regexp"
	"strings"

	"gauas.local/clawen/internal/toolaction"
)

// Only actual, unambiguous provider names are exposed, never arbitrary
// function names or extensions (which may contain account data).
func recognizedToolName(names ...json.RawMessage) string {
	name := ""
	for _, raw := range names {
		if len(raw) == 0 || string(raw) == "null" {
			continue
		}
		var candidate string
		if json.Unmarshal(raw, &candidate) != nil || !toolaction.ValidToolName(candidate) ||
			(name != "" && name != candidate) {
			return ""
		}
		name = candidate
	}
	return name
}

func shellTool(name string) bool {
	switch name {
	case "functions.exec", "functions.exec_command", "exec_command", "shell_command", "terminal.exec", "shell", "terminal", "local_shell":
		return true
	}
	return false
}

func codexCommand(itemType, name, command string, arguments json.RawMessage) string {
	if itemType != "command_execution" && itemType != "tool_call" {
		return ""
	}
	if itemType == "command_execution" {
		return command
	}
	if !shellTool(name) {
		return ""
	}
	if command != "" {
		return command
	}

	// Only published shell-like tool names and exact command fields qualify.
	// Other JSON arguments (including env maps) are not copied anywhere.
	var fields struct {
		Command string `json:"command"`
		Cmd     string `json:"cmd"`
	}
	if len(arguments) > maxClassifiedCommandBytes || json.Unmarshal(arguments, &fields) != nil ||
		(fields.Command != "" && fields.Cmd != "" && fields.Command != fields.Cmd) {
		return ""
	}
	if fields.Command != "" {
		return fields.Command
	}
	return fields.Cmd
}

func commandPreview(command string) (preview string, omitted bool) {
	if command == "" {
		return "", false
	}
	if commandAction(command) == toolaction.Generic {
		return "", true
	}
	words, ok := classifiedCommandWords(command)
	if !ok {
		return "", true
	}
	// Windows wrapper arguments are omitted; preserve a proven standalone
	// Start-Sleep instruction once its bounded grammar has been classified.
	name := strings.ToLower(commandName(words[0]))
	switch name {
	case "powershell", "powershell.exe", "pwsh", "pwsh.exe":
		inner, ok := commandWords(words[len(words)-1])
		if !ok || !isPowerShellDelay(inner) {
			return "", true
		}
		words = inner
	}
	words[0] = commandName(words[0])
	if strings.EqualFold(words[0], "Start-Sleep") {
		words[0] = "Start-Sleep"
		if len(words) == 3 {
			switch strings.ToLower(words[1]) {
			case "-seconds":
				words[1] = "-Seconds"
			case "-milliseconds":
				words[1] = "-Milliseconds"
			}
		}
	}
	// Accept the longest closed-vocabulary prefix. File paths, search
	// text, env, test selectors and arbitrary flags are never retained.
	for length := min(len(words), 6); length > 0; length-- {
		preview := strings.Join(words[:length], " ")
		if toolaction.ValidCommandPreview(preview) {
			return preview, length < len(words) || preview != strings.TrimSpace(command)
		}
	}
	return "", true
}

var goResultLine = regexp.MustCompile(`^(ok|FAIL|\?)\s+\S+(?:\s+([0-9]{1,6}(?:\.[0-9]{1,4})?s|\[no test files\]|\(cached\)|\[build failed\]))?$`)
var shellFailureLine = regexp.MustCompile(`(?i)(?:^|: )(permission denied|command not found|no such file or directory|access is denied)$`)
var pytestLine = regexp.MustCompile(`^=+\s+(.+?)\s+=+$`)

func safeOutputLine(action toolaction.Action, command, line string, failed bool) string {
	if failed {
		if match := shellFailureLine.FindStringSubmatch(line); match != nil {
			switch strings.ToLower(match[1]) {
			case "permission denied":
				return "Permission denied"
			case "command not found":
				return "Command not found"
			case "no such file or directory":
				return "No such file or directory"
			case "access is denied":
				return "Access is denied"
			}
		}
	}
	switch action {
	case toolaction.Test:
		if line == "PASS" || line == "FAIL" {
			return line
		}
		if matches := goResultLine.FindStringSubmatch(line); matches != nil {
			out := matches[1] + " [package omitted]"
			if matches[2] != "" {
				out += " " + matches[2]
			}
			if toolaction.ValidOutputLine(out) {
				return out
			}
		}
		if matches := pytestLine.FindStringSubmatch(line); matches != nil && toolaction.ValidOutputLine(matches[1]) {
			return matches[1]
		}
	case toolaction.GitStatus:
		if (command == "git status --short" || command == "git status -s") && len(line) > 3 && line[2] == ' ' {
			out := line[:2] + " [path omitted]"
			if toolaction.ValidOutputLine(out) {
				return out
			}
		}
	}
	return ""
}

func addOutput(detail *toolaction.Details, action toolaction.Action, raw json.RawMessage, failed bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return
	}
	var value string
	if json.Unmarshal(raw, &value) != nil || len(value) > toolaction.MaxOutputBytes {
		detail.OutputOmitted = true
		return
	}
	// Preserve the observed size, not arbitrary file content or test logs.
	bytes, lines := len(value), strings.Count(value, "\n")
	if value != "" && !strings.HasSuffix(value, "\n") {
		lines++
	}
	detail.OutputBytes, detail.OutputLines = &bytes, &lines
	if value == "" {
		return
	}
	for _, line := range strings.Split(strings.TrimSuffix(value, "\n"), "\n") {
		line = strings.TrimSuffix(line, "\r")
		safe := safeOutputLine(action, detail.Command, line, failed)
		if safe == "" || len(detail.OutputPreview) >= toolaction.MaxPreviewLines {
			detail.OutputOmitted = true
			continue
		}
		detail.OutputPreview = append(detail.OutputPreview, safe)
		if safe != line {
			detail.OutputOmitted = true
		}
	}
}

func codexToolDetails(itemType, name, command string, action toolaction.Action, status ToolStatus,
	exitCode *int, arguments, output, changes json.RawMessage, previous *toolaction.Details) *toolaction.Details {
	if !toolaction.ValidToolName(itemType) {
		return nil
	}
	detail := &toolaction.Details{Tool: itemType}
	if itemType == "tool_call" && name != "" {
		detail.Tool = name
	}
	detail.Command, detail.CommandOmitted = commandPreview(command)
	if detail.Command == "" && command != "" {
		detail.CommandSteps, _ = compoundCommandMetadata(command)
	}
	if command == "" && previous != nil {
		detail.Command, detail.CommandOmitted = previous.Command, previous.CommandOmitted
		detail.CommandSteps = previous.CommandSteps
	}
	if itemType == "command_execution" || shellTool(name) || (itemType == "tool_call" && detail.Command != "") {
		if detail.Command == "" {
			detail.CommandOmitted = true
		}
		addOutput(detail, action, output, status == ToolFailed)
		if status != ToolRunning && exitCode != nil {
			detail.ExitCode = exitCode
		}
	} else {
		// Never expose raw MCP, app, browsing, generic or file-change payloads.
		detail.OutputOmitted = true
	}
	if itemType == "file_change" && len(changes) <= toolaction.MaxOutputBytes {
		var entries []json.RawMessage
		if json.Unmarshal(changes, &entries) == nil && entries != nil {
			count := len(entries)
			detail.ResultCount = &count
		}
	}
	if action == toolaction.Wait && name == "clock.wait" && len(arguments) <= maxClassifiedCommandBytes {
		var args struct {
			Seconds *float64 `json:"seconds"`
		}
		if json.Unmarshal(arguments, &args) == nil && args.Seconds != nil && *args.Seconds >= 0 && *args.Seconds <= 3600 {
			detail.WaitSeconds = args.Seconds
		}
	}
	return withFailure(detail, status)
}

func claudeToolDetails(name string) *toolaction.Details {
	// Claude is configured without shell/write tools. Even if a provider
	// announces an unexpected tool, never persist its raw name or inputs.
	if !toolaction.ValidToolName(name) {
		if strings.HasPrefix(name, "mcp__") {
			name = "mcp_tool"
		} else {
			name = "other_tool"
		}
	}
	return &toolaction.Details{Tool: name, OutputOmitted: true}
}

func claudeResultDetails(record *toolRecord, raw json.RawMessage, status ToolStatus) *toolaction.Details {
	if record == nil || record.details == nil {
		return nil
	}
	detail := &toolaction.Details{Tool: record.details.Tool, OutputOmitted: true}
	// Only read/search output metadata, never file contents or raw tool input.
	switch detail.Tool {
	case "Read", "Grep", "Glob":
		var text string
		if json.Unmarshal(raw, &text) == nil {
			addOutput(detail, record.action, raw, false)
		} else {
			var blocks []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			}
			if json.Unmarshal(raw, &blocks) == nil {
				bytes, lines := 0, 0
				for _, block := range blocks {
					if block.Type != "text" {
						continue
					}
					bytes += len(block.Text)
					lines += strings.Count(block.Text, "\n")
					if block.Text != "" && !strings.HasSuffix(block.Text, "\n") {
						lines++
					}
				}
				if bytes <= toolaction.MaxOutputBytes && lines <= toolaction.MaxOutputBytes {
					detail.OutputBytes, detail.OutputLines = &bytes, &lines
				}
			}
		}
	}
	return withFailure(detail, status)
}

func withFailure(detail *toolaction.Details, status ToolStatus) *toolaction.Details {
	switch status {
	case ToolFailed:
		detail.Failure = "provider"
		if detail.ExitCode != nil && *detail.ExitCode != 0 {
			detail.Failure = "exit"
		}
	case ToolCancelled:
		detail.Failure = "cancelled"
	}
	if !toolaction.ValidDetails(detail) {
		return nil
	}
	return detail
}
