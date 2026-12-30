package main

import (
	"errors"

	"gauas.local/clawen/internal/agentruntime"
	"gauas.local/clawen/internal/chatstore"
)

var errPickedFolder = errors.New("choose the folder using Clawen's native directory picker")

// Only a folder explicitly picked this launch may be newly registered.
// Existing persisted workspace IDs can be reused after restarting.
func (r *Runtime) approvedFolder(path string) (string, error) {
	folder, err := agentruntime.Workspace(path)
	if err != nil {
		return "", errPickedFolder
	}

	r.mu.RLock()
	_, picked := r.pickedWorkspaces[folder]
	r.mu.RUnlock()

	if !picked {
		return "", errPickedFolder
	}

	return folder, nil
}

func withRuntime[T any](r *Runtime, call func(*agentruntime.Service) (T, error)) (T, error) {
	service, err := r.ready()
	if err != nil {
		var zero T
		return zero, err
	}

	return call(service)
}

func (r *Runtime) ListAgents() ([]chatstore.Agent, error) {
	return withRuntime(r, (*agentruntime.Service).ListAgents)
}

func (r *Runtime) CreateAgent(input chatstore.AgentInput) (chatstore.Agent, error) {
	return withRuntime(r, func(service *agentruntime.Service) (chatstore.Agent, error) {
		return service.CreateAgent(input)
	})
}

func (r *Runtime) UpdateAgent(id string, input chatstore.AgentInput) (chatstore.Agent, error) {
	return withRuntime(r, func(service *agentruntime.Service) (chatstore.Agent, error) {
		return service.UpdateAgent(id, input)
	})
}

func (r *Runtime) DeleteAgent(id string) error {
	service, err := r.ready()
	if err != nil {
		return err
	}

	return service.DeleteAgent(id)
}

func (r *Runtime) ListProjects() ([]chatstore.Project, error) {
	return withRuntime(r, (*agentruntime.Service).ListProjects)
}

func (r *Runtime) CreateProject(input chatstore.ProjectInput) (chatstore.Project, error) {
	path, err := r.approvedFolder(input.RootDir)
	if err != nil {
		return chatstore.Project{}, err
	}

	input.RootDir = path
	return withRuntime(r, func(service *agentruntime.Service) (chatstore.Project, error) {
		return service.CreateProject(input)
	})
}

func (r *Runtime) UpdateProject(id string, input chatstore.ProjectInput) (chatstore.Project, error) {
	service, err := r.ready()
	if err != nil {
		return chatstore.Project{}, err
	}

	old, err := service.GetProject(id)
	if err != nil {
		return chatstore.Project{}, err
	}

	if input.RootDir != old.RootDir {
		input.RootDir, err = r.approvedFolder(input.RootDir)
		if err != nil {
			return chatstore.Project{}, err
		}
	}

	return service.UpdateProject(id, input)
}

func (r *Runtime) DeleteProject(id string) error {
	service, err := r.ready()
	if err != nil {
		return err
	}

	return service.DeleteProject(id)
}

func (r *Runtime) ListWorkspaces(projectID string) ([]chatstore.Workspace, error) {
	return withRuntime(r, func(service *agentruntime.Service) ([]chatstore.Workspace, error) {
		return service.ListWorkspaces(projectID)
	})
}

func (r *Runtime) CreateWorkspace(input chatstore.WorkspaceInput) (chatstore.Workspace, error) {
	path, err := r.approvedFolder(input.Path)
	if err != nil {
		return chatstore.Workspace{}, err
	}

	input.Path = path
	return withRuntime(r, func(service *agentruntime.Service) (chatstore.Workspace, error) {
		return service.CreateWorkspace(input)
	})
}

func (r *Runtime) UpdateWorkspace(id string, input chatstore.WorkspaceInput) (chatstore.Workspace, error) {
	service, err := r.ready()
	if err != nil {
		return chatstore.Workspace{}, err
	}

	old, err := service.GetWorkspace(id)
	if err != nil {
		return chatstore.Workspace{}, err
	}

	if input.Path != old.Path {
		input.Path, err = r.approvedFolder(input.Path)
		if err != nil {
			return chatstore.Workspace{}, err
		}
	}

	return service.UpdateWorkspace(id, input)
}

func (r *Runtime) DeleteWorkspace(id string) error {
	service, err := r.ready()
	if err != nil {
		return err
	}

	return service.DeleteWorkspace(id)
}

func (r *Runtime) ListAgentRoleCatalog() chatstore.RoleCatalog {
	return chatstore.AgentRoleCatalog()
}

func (r *Runtime) ListProjectAgents(projectID string) ([]chatstore.Agent, error) {
	return withRuntime(r, func(service *agentruntime.Service) ([]chatstore.Agent, error) {
		return service.ListProjectAgents(projectID)
	})
}

func (r *Runtime) SetProjectAgents(projectID string, agentIDs []string) ([]chatstore.Agent, error) {
	return withRuntime(r, func(service *agentruntime.Service) ([]chatstore.Agent, error) {
		return service.SetProjectAgents(projectID, agentIDs)
	})
}
