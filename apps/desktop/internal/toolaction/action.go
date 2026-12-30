// Package toolaction defines the fixed, redacted vocabulary shared by
// provider adapters, the live event bridge, and durable chat history.
package toolaction

type Action string

const (
	Generic    Action = "generic"
	ListFiles  Action = "list-files"
	ReadFile   Action = "read-file"
	SearchCode Action = "search-code"
	GitStatus  Action = "git-status"
	GitDiff    Action = "git-diff"
	GitLog     Action = "git-log"
	Test       Action = "test"
	Build      Action = "build"
	Terminal   Action = "terminal"
	Wait       Action = "wait"
	EditFile   Action = "edit-file"
	SearchWeb  Action = "search-web"
	Browser    Action = "browser"
	App        Action = "app"
	MCP        Action = "mcp"
)

func Valid(action Action) bool {
	switch action {
	case Generic, ListFiles, ReadFile, SearchCode, GitStatus, GitDiff, GitLog,
		Test, Build, Terminal, Wait, EditFile, SearchWeb, Browser, App, MCP:
		return true
	}
	return false
}
