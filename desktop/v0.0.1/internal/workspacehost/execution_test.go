package workspacehost

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
)

const savedFixtureID = "0123456789abcdef0123456789abcdef"

func remoteFixture(kind Kind) Profile {
	p := Profile{ID: savedFixtureID, Name: "Fixture", Kind: kind, ProjectPath: "/work/it's $(printf bad);literal"}
	if kind == SSH {
		p.Host, p.User, p.Port = "host.example", "dev", 22
	} else {
		p.Distribution = "Ubuntu QA"
	}
	return p
}
func fixtureFind(kind Kind) (string, error) { return string(kind) + "-fixture", nil }

func TestRemoteScopeRejectsForeignResume(t *testing.T) {
	p := remoteFixture(SSH)
	target, err := NewTarget(p)
	if err != nil || len(target.Scope()) != 64 {
		t.Fatalf("invalid target: %v", err)
	}
	p.Name = "Renamed"
	rename, _ := NewTarget(p)
	if rename.Scope() != target.Scope() {
		t.Fatal("display rename invalidated scope")
	}
	p.ProjectPath = "/other"
	other, _ := NewTarget(p)
	if other.Scope() == target.Scope() || !errors.Is(other.ValidateResume("existing", target.Scope()), ErrResumeScope) {
		t.Fatal("cross-workspace resume accepted")
	}
	if !errors.Is(target.ValidateResume("existing", ""), ErrResumeScope) || target.ValidateResume("existing", target.Scope()) != nil {
		t.Fatal("scope required for resume")
	}
	p.ID = ""
	if _, err := NewTarget(p); !errors.Is(err, ErrExecutionHost) {
		t.Fatal("unsaved profile accepted")
	}
}

func TestRemoteProviderTransport(t *testing.T) {
	p := remoteFixture(SSH)
	target, _ := NewTarget(p)
	arg := "literal '$(bad);"
	ssh, err := target.providerCommand(fixtureFind, "codex", []string{"exec", arg})
	if err != nil {
		t.Fatal(err)
	}
	for _, required := range []string{"StrictHostKeyChecking=yes", "BatchMode=yes", "ForwardAgent=no", "ClearAllForwardings=yes", "ProxyCommand=none", "ControlMaster=no", "ServerAliveInterval=15", "ServerAliveCountMax=2", "-T", "--", p.Host} {
		if !slices.Contains(ssh.Args, required) {
			t.Fatalf("missing SSH safety option %s", required)
		}
	}
	if slices.Contains(ssh.Args, "-n") {
		t.Fatal("prompt stdin disabled")
	}
	command := ssh.Args[len(ssh.Args)-1]
	for _, token := range []string{p.ProjectPath, arg, "codex", "ssh", "1200s"} {
		if !strings.Contains(command, shellQuote(token)) {
			t.Fatalf("remote token not quoted: %s", token)
		}
	}
	wslTarget, _ := NewTarget(remoteFixture(WSL))
	wsl, err := wslTarget.providerCommand(fixtureFind, "claude", []string{arg})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"--distribution", "Ubuntu QA", "--exec", remoteShell, "-c", launchScript, "clawen", p.ProjectPath, "wsl", "1200s", "--kill-after=2s", "claude", arg}
	if !slices.Equal(wsl.Args, want) {
		t.Fatalf("WSL argv lost boundary: %q", wsl.Args)
	}
	if _, err := target.providerCommand(fixtureFind, "sh", nil); !errors.Is(err, ErrExecutionHost) {
		t.Fatal("arbitrary executable accepted")
	}
	if _, err := target.providerCommand(fixtureFind, "codex", []string{"\x00"}); !errors.Is(err, ErrExecutionHost) {
		t.Fatal("NUL argument accepted")
	}
}

func TestRemoteDiscoveryIsOneBoundedProbe(t *testing.T) {
	for _, kind := range []Kind{SSH, WSL} {
		t.Run(string(kind), func(t *testing.T) {
			target, _ := NewTarget(remoteFixture(kind))
			calls := 0
			discovery, err := target.discover(context.Background(), fixtureFind, func(ctx context.Context, exe string, args []string) ([]byte, error) {
				calls++
				if _, bounded := ctx.Deadline(); !bounded || exe != string(kind)+"-fixture" {
					t.Fatal("probe did not use selected transport/deadline")
				}
				if kind == SSH && !slices.Contains(args, "-n") {
					t.Fatal("discovery can read stdin")
				}
				return []byte("codex=1\nclaude=0\n"), nil
			})
			if err != nil || calls != 1 || !discovery.Codex || discovery.Claude {
				t.Fatalf("incorrect discovery: %+v %v", discovery, err)
			}
		})
	}
	for _, bad := range []string{"codex=1", "codex=1\ncodex=0", "codex=1\nclaude=maybe", "secret stdout\ncodex=1\nclaude=0"} {
		if _, err := parseProviderDiscovery([]byte(bad)); !errors.Is(err, ErrRemoteDiscovery) {
			t.Fatalf("malformed probe accepted: %q", bad)
		}
	}
}
