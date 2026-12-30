package agentcli

import (
	"slices"
	"testing"
)

func TestCodexResumeParentOptionsPrecedeSubcommand(t *testing.T) {
	session := "550e8400-e29b-41d4-a716-446655440000"

	args := (codexAdapter{}).args(Request{SessionID: session})
	execAt, colorAt, resumeAt := slices.Index(args, "exec"), slices.Index(args, "--color"), slices.Index(args, "resume")
	if execAt < 0 || colorAt != execAt+1 || resumeAt != colorAt+2 || args[colorAt+1] != "never" {
		t.Fatalf("exec-level color option must precede resume: %v", args)
	}

	if args[resumeAt+1] != "--json" || args[len(args)-2] != session || args[len(args)-1] != "-" {
		t.Fatalf("resume must receive JSON, the persisted session ID and prompt stdin: %v", args)
	}

	if !slices.Contains(args, "read-only") || !slices.Contains(args, "--ask-for-approval") {
		t.Fatalf("resume lost restricted CLI permissions: %v", args)
	}

	initial := (codexAdapter{}).args(Request{})
	if slices.Contains(initial, "resume") || !slices.Contains(initial, "--no-subagents") || initial[len(initial)-1] != "-" {
		t.Fatalf("initial turn lost its expected restrictions: %v", initial)
	}
}
