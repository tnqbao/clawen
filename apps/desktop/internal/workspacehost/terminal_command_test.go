package workspacehost

import (
	"errors"
	"reflect"
	"strings"
	"testing"
)

func fixtureTerminalProfile(kind Kind) Profile {
	p := Profile{ID: strings.Repeat("a", 32), Name: "Fixture", Kind: kind, ProjectPath: "/home/fixture/project"}
	if kind == WSL {
		p.Distribution = "Ubuntu Test"
	} else {
		p.Host = "example.invalid"
		p.User = "fixture"
		p.Port = 22
	}
	return p
}

func TestTerminalInvocationIsBoundAndInert(t *testing.T) {
	for _, kind := range []Kind{WSL, SSH} {
		t.Run(string(kind), func(t *testing.T) {
			profile := fixtureTerminalProfile(kind)
			profile.ProjectPath = "/home/fixture/a'b;$(touch sentinel)"
			target, err := NewTarget(profile)
			if err != nil {
				t.Fatal(err)
			}

			calls := 0
			command, err := target.terminalCommand(func(got Kind) (string, error) {
				calls++
				if got != kind {
					t.Fatalf("wrong helper: %s", got)
				}
				return "/fixture/transport", nil
			})
			if err != nil {
				t.Fatal(err)
			}
			if calls != 1 || command.Executable != "/fixture/transport" || command.Directory != profile.ProjectPath {
				t.Fatalf("unexpected invocation: %+v", command)
			}

			if kind == WSL {
				want := []string{"--distribution", "Ubuntu Test", "--exec", remoteShell, "-c", terminalScript, "clawen", profile.ProjectPath, "wsl"}
				if !reflect.DeepEqual(command.Args, want) {
					t.Fatalf("args = %#v", command.Args)
				}
				return
			}

			last := command.Args[len(command.Args)-1]
			want := strings.Join([]string{shellQuote(remoteShell), shellQuote("-c"), shellQuote(terminalScript), shellQuote("clawen"), shellQuote(profile.ProjectPath), shellQuote("ssh")}, " ")
			if last != want {
				t.Fatalf("unsafe command: %q", last)
			}
			joined := " " + strings.Join(command.Args[:len(command.Args)-1], " ") + " "
			for _, required := range []string{" -tt ", " -F none ", " BatchMode=yes ", " StrictHostKeyChecking=yes ", " ClearAllForwardings=yes ", " ForwardAgent=no ", " -e none ", " ServerAliveInterval=15 ", " ServerAliveCountMax=2 ", " -l fixture ", " -- example.invalid "} {
				if !strings.Contains(joined, required) {
					t.Errorf("missing %q", required)
				}
			}
			for _, forbidden := range []string{" -n ", " -T ", " StrictHostKeyChecking=no ", " ForwardAgent=yes "} {
				if strings.Contains(joined, forbidden) {
					t.Errorf("forbidden %q", forbidden)
				}
			}
		})
	}
}

func TestTerminalRejectsInvalidOrUnresolvedTargets(t *testing.T) {
	find := func(Kind) (string, error) { t.Fatal("invalid target reached helper"); return "", nil }
	if _, err := (Target{}).terminalCommand(find); err == nil {
		t.Fatal("zero target accepted")
	}

	for _, mutation := range []func(*Profile){
		func(p *Profile) { p.ID = "" },
		func(p *Profile) { p.User = "" },
		func(p *Profile) { p.Host = "-oProxyCommand=bad" },
		func(p *Profile) { p.ProjectPath = "/home/../escape" },
	} {
		profile := fixtureTerminalProfile(SSH)
		mutation(&profile)
		if _, err := terminalCommandArgs(profile); err == nil {
			t.Fatal("invalid profile accepted")
		}
	}

	target, err := NewTarget(fixtureTerminalProfile(WSL))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := target.terminalCommand(func(Kind) (string, error) { return "", errExecutable }); !errors.Is(err, errExecutable) {
		t.Fatalf("unexpected unavailable error: %v", err)
	}
}
