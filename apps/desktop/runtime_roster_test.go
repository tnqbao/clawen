package main

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
)

func TestRosterBindingRequiresNativeDirectoryPicker(t *testing.T) {
	store, err := chatstore.Open(context.Background(), filepath.Join(t.TempDir(), "chat.sqlite"))
	if err != nil {
		t.Fatal(err)
	}

	service, err := agentruntime.New(store, agentcli.NewRegistry(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()

	folder := t.TempDir()
	binding := &Runtime{service: service, pickedWorkspaces: make(map[string]struct{})}
	projectInput := chatstore.ProjectInput{Name: "Project", RootDir: folder}
	workspaceInput := chatstore.WorkspaceInput{Name: "Folder", Path: folder}

	if _, err := binding.CreateProject(projectInput); !errors.Is(err, errPickedFolder) {
		t.Fatalf("project accepted arbitrary folder: %v", err)
	}

	if _, err := binding.CreateWorkspace(workspaceInput); !errors.Is(err, errPickedFolder) {
		t.Fatalf("workspace accepted arbitrary folder: %v", err)
	}

	binding.pickedWorkspaces[folder] = struct{}{}
	project, err := binding.CreateProject(projectInput)
	if err != nil {
		t.Fatal(err)
	}

	dirs, err := binding.ListWorkspaces(project.ID)
	if err != nil || len(dirs) != 1 || dirs[0].Path != folder {
		t.Fatalf("selected root workspace missing: %+v %v", dirs, err)
	}

	binding.pickedWorkspaces = make(map[string]struct{})
	projectInput.Name = "Renamed"
	if _, err := binding.UpdateProject(project.ID, projectInput); err != nil {
		t.Fatalf("rename must not require reselecting unchanged folder: %v", err)
	}

	projectInput.RootDir = t.TempDir()
	if _, err := binding.UpdateProject(project.ID, projectInput); !errors.Is(err, errPickedFolder) {
		t.Fatalf("unselected changed root accepted: %v", err)
	}

	agent, err := binding.CreateAgent(chatstore.AgentInput{Name: "User bot", Avatar: "orange", Provider: "codex"})
	if err != nil {
		t.Fatal(err)
	}

	_, err = binding.CreateSession(chatstore.SessionInput{AgentID: agent.ID, Provider: "codex", WorkingDir: folder})
	if !errors.Is(err, errPickedFolder) {
		t.Fatalf("raw folder accepted without picker: %v", err)
	}
}
