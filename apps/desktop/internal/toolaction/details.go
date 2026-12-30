package toolaction

import (
	"encoding/json"
	"math"
	"regexp"
	"slices"
)

const (
	MaxDetailBytes  = 2048
	MaxOutputBytes  = 8 << 20
	MaxPreviewLines = 6
	MaxCommandSteps = 8
)

// Details is a safe local summary, not a raw transcript. Only closed-vocabulary
// names, bounded numbers, known command prefixes and sanitized output lines
// can cross the provider, persistence and UI boundaries.
type Details struct {
	Tool           string   `json:"tool"`
	Command        string   `json:"command,omitempty"`
	CommandSteps   []string `json:"commandSteps,omitempty"`
	CommandOmitted bool     `json:"commandOmitted,omitempty"`
	WaitSeconds    *float64 `json:"waitSeconds,omitempty"`
	ExitCode       *int     `json:"exitCode,omitempty"`
	OutputBytes    *int     `json:"outputBytes,omitempty"`
	OutputLines    *int     `json:"outputLines,omitempty"`
	OutputPreview  []string `json:"outputPreview,omitempty"`
	OutputOmitted  bool     `json:"outputOmitted,omitempty"`
	ResultCount    *int     `json:"resultCount,omitempty"`
	Failure        string   `json:"failure,omitempty"`
}

var safeTools = []string{
	"command_execution", "file_change", "mcp_tool_call", "web_search", "browser_use", "browser_action",
	"tool_call", "collab_tool_call", "app_tool_call",
	// Public Codex exec generic item names. The raw tool call may contain only
	// its name, with no command, result, or reliable success evidence.
	"exec", "tool_search", "update_plan", "image_generation",
	"local_shell", "write_stdin", "view_image", "apply_patch",
	"sleep", "wait", "clock.wait", "functions.wait",
	"functions.exec", "functions.exec_command", "exec_command", "shell_command", "terminal.exec", "shell", "terminal",
	"Bash", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Grep", "Glob", "WebSearch", "WebFetch",
	"mcp_tool", "other_tool",
}

var safeCommandPrefixes = []string{
	"cd", "ls", "ls -l", "ls -a", "ls -la", "ls -al", "tree", "find", "fd", "cat", "head", "tail", "less", "more",
	"sed -n", "rg", "rg --files", "grep", "ag",
	"git status", "git status --short", "git status -s", "git diff", "git diff --stat", "git log", "git show",
	"go test", "go test ./...", "go build", "go build ./...",
	"npm test", "npm run test", "npm run build", "npm build",
	"pnpm test", "pnpm run test", "pnpm run build", "pnpm build",
	"yarn test", "yarn run test", "yarn run build", "yarn build",
	"bun test", "bun run test", "bun run build", "bun build",
	"cargo test", "cargo build", "make test", "make build", "make compile", "make package",
	"mvn test", "mvn package", "mvn compile", "gradle test", "gradle build",
	"pytest", "jest", "vitest", "ctest", "python -m pytest", "python3 -m pytest", "python -m unittest", "python3 -m unittest",
	"tsc", "gcc", "g++", "clang", "cmake", "ninja", "pwd", "echo", "printf", "whoami", "date",
}

var safeDelay = regexp.MustCompile(`^(?:sleep(?: (?:[0-9]{1,5}(?:\.[0-9]{1,3})?|\.[0-9]{1,3})[smhd]?){1,4}|Start-Sleep(?: -(?:Seconds|Milliseconds))? (?:[0-9]{1,5}(?:\.[0-9]{1,3})?|\.[0-9]{1,3}))$`)
var safePackageResult = regexp.MustCompile(`^(?:ok|FAIL|\?) \[package omitted\](?: (?:[0-9]{1,6}(?:\.[0-9]{1,4})?s|\[no test files\]|\(cached\)|\[build failed\]))?$`)
var safeTestSummary = regexp.MustCompile(`^(?:[0-9]{1,6} (?:passed|failed|skipped|errors?|xfailed|xpassed))(?:, [0-9]{1,6} (?:passed|failed|skipped|errors?|xfailed|xpassed)){0,5} in [0-9]{1,6}(?:\.[0-9]{1,4})?s$`)
var safeStatusLine = regexp.MustCompile(`^[ MADRCU?!]{2} \[path omitted\]$`)

func ValidToolName(name string) bool {
	return slices.Contains(safeTools, name)
}

func ValidCommandPreview(command string) bool {
	return slices.Contains(safeCommandPrefixes, command) || safeDelay.MatchString(command)
}

func ValidOutputLine(line string) bool {
	return line == "PASS" || line == "FAIL" || line == "Permission denied" || line == "Command not found" || line == "No such file or directory" || line == "Access is denied" || safePackageResult.MatchString(line) || safeStatusLine.MatchString(line) || safeTestSummary.MatchString(line)
}

func bounded(value *int, max int) bool {
	return value == nil || (*value >= 0 && *value <= max)
}

func ValidDetails(detail *Details) bool {
	if detail == nil {
		return true
	}
	if !ValidToolName(detail.Tool) || (detail.Command != "" && !ValidCommandPreview(detail.Command)) ||
		!bounded(detail.OutputBytes, MaxOutputBytes) || !bounded(detail.OutputLines, MaxOutputBytes) ||
		!bounded(detail.ResultCount, MaxOutputBytes) || len(detail.OutputPreview) > MaxPreviewLines || (len(detail.CommandSteps) == 1 || len(detail.CommandSteps) > MaxCommandSteps) ||
		(detail.ExitCode != nil && (*detail.ExitCode < -2147483648 || *detail.ExitCode > 2147483647)) {
		return false
	}
	if detail.WaitSeconds != nil && (math.IsNaN(*detail.WaitSeconds) || math.IsInf(*detail.WaitSeconds, 0) ||
		*detail.WaitSeconds < 0 || *detail.WaitSeconds > 3600) {
		return false
	}
	for _, step := range detail.CommandSteps {
		if !ValidCommandPreview(step) {
			return false
		}
	}
	for _, line := range detail.OutputPreview {
		if !ValidOutputLine(line) {
			return false
		}
	}
	switch detail.Failure {
	case "", "exit", "provider", "cancelled", "missing-result":
	default:
		return false
	}
	encoded, err := json.Marshal(detail)
	return err == nil && len(encoded) <= MaxDetailBytes
}

// MergeDetails retains start evidence and updates only bounded result fields.
// Invalid snapshots are dropped in full rather than partially exposing payloads.
func MergeDetails(previous, incoming *Details) *Details {
	if !ValidDetails(previous) {
		previous = nil
	}
	if !ValidDetails(incoming) || incoming == nil {
		return previous
	}
	if previous == nil {
		return incoming
	}
	merged := *previous
	if merged.Tool == "tool_call" && incoming.Tool != "tool_call" {
		merged.Tool = incoming.Tool
	}
	if merged.Command == "" && incoming.Command != "" {
		merged.Command = incoming.Command
	}
	if len(merged.CommandSteps) == 0 {
		merged.CommandSteps = incoming.CommandSteps
	}
	merged.CommandOmitted = merged.CommandOmitted || incoming.CommandOmitted
	if merged.WaitSeconds == nil {
		merged.WaitSeconds = incoming.WaitSeconds
	}
	if incoming.ExitCode != nil {
		merged.ExitCode = incoming.ExitCode
	}
	if incoming.OutputBytes != nil {
		merged.OutputBytes = incoming.OutputBytes
		merged.OutputLines = incoming.OutputLines
		merged.OutputPreview = incoming.OutputPreview
		merged.OutputOmitted = incoming.OutputOmitted
	} else {
		merged.OutputOmitted = merged.OutputOmitted || incoming.OutputOmitted
	}
	if incoming.ResultCount != nil {
		merged.ResultCount = incoming.ResultCount
	}
	if incoming.Failure != "" {
		merged.Failure = incoming.Failure
	}
	return &merged
}
