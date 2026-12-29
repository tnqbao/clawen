package main

import (
	"errors"
	"testing"

	"gauas.local/clawen/internal/appdata"
	"gauas.local/clawen/internal/terminal"
	"gauas.local/clawen/internal/workspacehost"
)

func TestRemoteTerminalSelectionRejectsStaleScope(t *testing.T) {
	t.Setenv("CLAWEN_DATA_HOME", t.TempDir())
	data, err := appdata.Open()
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()

	manager := terminal.NewManager(nil)
	defer manager.Shutdown()
	r := &Runtime{data: data, terminals: manager}

	// Reserved .invalid host; a test must reject before launching any helper.
	profile := workspacehost.Profile{Name: "Fixture", Kind: workspacehost.SSH, Host: "fixture.invalid", User: "fixture", Port: 22, ProjectPath: "/work/fixture"}
	saved, err := r.SaveWorkspaceHost(profile)
	if err != nil {
		t.Fatal(err)
	}

	list, err := r.ListRemoteTerminalTargets()
	if err != nil || len(list) != 1 || list[0].ID != saved.ID || list[0].Scope == "" || list[0].Directory != profile.ProjectPath {
		t.Fatalf("unexpected targets: %+v, %v", list, err)
	}

	scope := list[0].Scope
	for _, pair := range [][2]string{{"local", scope}, {saved.ID, ""}, {saved.ID, "stale"}, {"missing", scope}} {
		if _, err := r.OpenRemoteTerminal(pair[0], pair[1], 80, 24); !errors.Is(err, errRemoteTerminalTarget) {
			t.Fatalf("selection should fail before starting transport: %v", err)
		}
	}

	profile.ID = saved.ID
	profile.ProjectPath = "/work/changed"
	if _, err := r.SaveWorkspaceHost(profile); err != nil {
		t.Fatal(err)
	}
	if _, err := r.OpenRemoteTerminal(saved.ID, scope, 80, 24); !errors.Is(err, errRemoteTerminalTarget) {
		t.Fatalf("changed profile accepted: %v", err)
	}

	list, err = r.ListRemoteTerminalTargets()
	if err != nil || len(list) != 1 || list[0].Scope == scope {
		t.Fatalf("scope was not updated: %+v, %v", list, err)
	}

	// Valid scope, deliberately invalid dimensions: no transport launch.
	if _, err := r.OpenRemoteTerminal(saved.ID, list[0].Scope, 0, 24); err == nil {
		t.Fatal("invalid terminal dimensions accepted")
	}

	if err := r.DeleteWorkspaceHost(saved.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.OpenRemoteTerminal(saved.ID, list[0].Scope, 80, 24); !errors.Is(err, errRemoteTerminalTarget) {
		t.Fatalf("deleted profile accepted: %v", err)
	}
}
