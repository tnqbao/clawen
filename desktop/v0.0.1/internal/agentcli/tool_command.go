package agentcli

import (
	"regexp"
	"strings"

	"gauas.local/clawen/internal/toolaction"
)

const maxClassifiedCommandBytes = 64 << 10

var printRange = regexp.MustCompile(`^[0-9]+(?:,[0-9]+|,\$)?p$`)

var sleepDuration = regexp.MustCompile(`^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)[smhd]?$`)
var numericDuration = regexp.MustCompile(`^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$`)

// Codex on Windows may use the full executable path. Normalize only the
// conventional known PowerShell wrappers; leave other programs untouched.
var windowsShellPath = regexp.MustCompile(`(?i)^(?:"[a-z]:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe"|[a-z]:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe|"[a-z]:\\Program Files\\PowerShell\\[0-9]+\\pwsh\.exe")[ \t]+`)

// commandWords parses a deliberately small subset of shell syntax. It never
// executes input and never resolves variables, expands globs or reads files.
// Compound commands are ambiguous, so report only the generic category.
func commandWords(command string) ([]string, bool) {
	if len(command) > maxClassifiedCommandBytes {
		return nil, false
	}

	var words []string
	var word strings.Builder
	var quote byte
	var active, escape bool

	for i := 0; i < len(command); i++ {
		c := command[i]
		switch {
		case escape:
			word.WriteByte(c)
			active, escape = true, false
		case quote == '\'':
			if c == quote {
				quote = 0
			} else {
				word.WriteByte(c)
			}
		case c == '\\':
			escape = true
		case quote != 0:
			if c == '$' || c == '`' {
				return nil, false
			}
			if c == quote {
				quote = 0
			} else {
				word.WriteByte(c)
			}
		case c == '\'' || c == '"':
			active, quote = true, c
		case c == ' ' || c == '\t':
			if active {
				words = append(words, word.String())
				word.Reset()
				active = false
			}
		case strings.ContainsRune(";&|<>\n\r()`$", rune(c)):
			return nil, false
		default:
			word.WriteByte(c)
			active = true
		}
	}

	if quote != 0 || escape {
		return nil, false
	}
	if active {
		words = append(words, word.String())
	}
	return words, len(words) > 0
}

func commandName(word string) string {
	for _, prefix := range []string{"/bin/", "/usr/bin/", "/usr/local/bin/"} {
		if strings.HasPrefix(word, prefix) {
			return strings.TrimPrefix(word, prefix)
		}
	}
	return word
}

func classifiedCommandWords(command string) ([]string, bool) {
	if len(command) > maxClassifiedCommandBytes {
		return nil, false
	}

	command = windowsShellPath.ReplaceAllString(strings.TrimSpace(command), "powershell ")
	words, ok := commandWords(command)
	if !ok {
		return nil, false
	}

	// Codex often emits /bin/bash -lc 'actual command'. Only one known,
	// exact shell wrapper is supported; nested wrappers remain generic.
	if len(words) == 3 && (words[1] == "-c" || words[1] == "-lc") {
		switch commandName(words[0]) {
		case "bash", "sh", "zsh":
			words, ok = commandWords(words[2])
			if !ok {
				return nil, false
			}
		}
	}

	return words, true
}

func commandAction(command string) toolaction.Action {
	words, ok := classifiedCommandWords(command)
	if !ok {
		_, action := compoundCommandMetadata(command)
		return action
	}

	if isDelayCommand(words) {
		return toolaction.Wait
	}

	name := commandName(words[0])
	sub := ""
	if len(words) > 1 {
		sub = words[1]
	}
	switch name {
	case "ls", "tree":
		return toolaction.ListFiles
	case "find", "fd":
		for _, word := range words[1:] {
			switch word {
			case "-delete", "-exec", "-execdir", "-ok", "-okdir", "-x", "--exec", "-X", "--exec-batch":
				return toolaction.Generic
			}
		}
		return toolaction.ListFiles
	case "cat", "head", "tail", "less", "more":
		return toolaction.ReadFile
	case "sed":
		// sed can write in place; only recognize explicit print usage.
		if len(words) >= 3 && sub == "-n" && printRange.MatchString(words[2]) {
			return toolaction.ReadFile
		}
	case "rg":
		if sub == "--files" {
			return toolaction.ListFiles
		}
		return toolaction.SearchCode
	case "grep", "ag":
		return toolaction.SearchCode
	case "git":
		switch sub {
		case "status":
			return toolaction.GitStatus
		case "diff":
			return toolaction.GitDiff
		case "log", "show":
			return toolaction.GitLog
		}
	case "npm", "pnpm", "yarn", "bun":
		if sub == "run" && len(words) > 2 {
			sub = words[2]
		}
		return buildOrTest(sub)
	case "go", "cargo", "make", "mvn", "gradle":
		return buildOrTest(sub)
	case "pytest", "jest", "vitest", "ctest":
		return toolaction.Test
	case "python", "python3":
		if len(words) > 2 && sub == "-m" && (words[2] == "pytest" || words[2] == "unittest") {
			return toolaction.Test
		}
	case "tsc", "gcc", "g++", "clang", "cmake", "ninja":
		return toolaction.Build
	case "cd", "pwd", "echo", "printf", "whoami", "date":
		return toolaction.Terminal
	}
	return toolaction.Generic
}

func buildOrTest(action string) toolaction.Action {
	switch action {
	case "test":
		return toolaction.Test
	case "build", "compile", "package":
		return toolaction.Build
	}
	return toolaction.Generic
}

// isDelayCommand recognizes a bounded grammar for explicit delays. No shell
// evaluation, raw argument display, compound commands or script bodies.
func isDelayCommand(words []string) bool {
	name := commandName(words[0])
	switch strings.ToLower(name) {
	case "powershell", "powershell.exe", "pwsh", "pwsh.exe":
		for i := 1; i < len(words); i++ {
			switch strings.ToLower(words[i]) {
			case "-noprofile", "-noninteractive", "-nologo":
				continue
			case "-command", "-c":
				if i+2 != len(words) {
					return false
				}
				inner, ok := commandWords(words[i+1])
				return ok && isPowerShellDelay(inner)
			default:
				return false
			}
		}
		return false
	}

	if isPowerShellDelay(words) {
		return true
	}
	if name != "sleep" || len(words) < 2 {
		return false
	}

	for _, word := range words[1:] {
		if !sleepDuration.MatchString(word) {
			return false
		}
	}
	return true
}

func isPowerShellDelay(words []string) bool {
	if len(words) < 2 || !strings.EqualFold(words[0], "Start-Sleep") {
		return false
	}
	i := 1
	if len(words) == 3 && (strings.EqualFold(words[1], "-Seconds") ||
		strings.EqualFold(words[1], "-Milliseconds")) {
		i++
	}
	return len(words) == i+1 && numericDuration.MatchString(words[i])
}
