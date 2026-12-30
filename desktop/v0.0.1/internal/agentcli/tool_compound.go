package agentcli

import (
	"strings"

	"gauas.local/clawen/internal/toolaction"
)

// compoundParts recognizes a small sequence grammar; it does not execute,
// expand or resolve any command. Conditional alternatives, pipes, background
// jobs, substitutions and redirects are deliberately not interpreted.
func compoundParts(command string) ([]string, bool) {
	if len(command) > maxClassifiedCommandBytes {
		return nil, false
	}

	command = strings.TrimSpace(command)
	if words, ok := commandWords(command); ok && len(words) == 3 && (words[1] == "-c" || words[1] == "-lc") {
		switch commandName(words[0]) {
		case "bash", "sh", "zsh":
			command = strings.TrimSpace(words[2])
		}
	}

	var parts []string
	var quote byte
	escaped := false
	start := 0

	push := func(end int) bool {
		part := strings.TrimSpace(command[start:end])
		if part == "" || len(parts) >= toolaction.MaxCommandSteps {
			return false
		}
		parts = append(parts, part)
		return true
	}

	for i := 0; i < len(command); i++ {
		c := command[i]
		switch {
		case escaped:
			escaped = false
		case quote == '\'':
			if c == quote {
				quote = 0
			}
		case c == '\\':
			escaped = true
		case quote != 0:
			if c == quote {
				quote = 0
			}
		case c == '\'' || c == '"':
			quote = c
		case c == '&':
			if i+1 >= len(command) || command[i+1] != '&' || !push(i) {
				return nil, false
			}
			i++
			start = i + 1
		case c == ';' || c == '\n':
			if !push(i) {
				return nil, false
			}
			start = i + 1
		case strings.ContainsRune("|<>()`$", rune(c)):
			return nil, false
		}
	}

	if quote != 0 || escaped || !push(len(command)) || len(parts) < 2 {
		return nil, false
	}
	return parts, true
}

// Only fully recognized command sequences receive a bounded preview. A
// directory change is context, not work. Mixed actions remain generic; a
// homogeneous sequence can describe its observed type without inventing
// individual outcomes (conditional commands may never run).
func compoundCommandMetadata(command string) ([]string, toolaction.Action) {
	parts, ok := compoundParts(command)
	if !ok {
		return nil, toolaction.Generic
	}

	var previews []string
	var action toolaction.Action
	mixed := false

	for _, part := range parts {
		words, parsed := commandWords(part)
		if !parsed {
			return nil, toolaction.Generic
		}
		name := commandName(words[0])
		if name == "bash" || name == "sh" || name == "zsh" {
			return nil, toolaction.Generic
		}

		partAction := commandAction(part)
		preview, _ := commandPreview(part)
		if partAction == toolaction.Generic || preview == "" {
			return nil, toolaction.Generic
		}
		previews = append(previews, preview)
		if name == "cd" {
			continue
		}

		if action == "" {
			action = partAction
		} else if action != partAction {
			mixed = true
		}
	}

	if mixed || action == "" || action == toolaction.Wait {
		action = toolaction.Generic
	}
	return previews, action
}
