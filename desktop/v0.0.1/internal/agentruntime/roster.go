package agentruntime

import (
	"context"
	"errors"
	"strings"

	"gauas.local/clawen/internal/chatstore"
)

var (
	ErrRosterInput      = errors.New("invalid roster data: check provider, mascot, role, skills, project membership and read-only permissions")
	ErrRosterNotFound   = errors.New("roster item not found")
	ErrRosterAssociated = errors.New("this item still has associated conversations or workspaces")
	ErrRosterConflict   = errors.New("this folder is already registered")
)

type rosterStore interface {
	ListAgents(context.Context) ([]chatstore.Agent, error)
	ListProjectAgents(context.Context, string) ([]chatstore.Agent, error)
	SetProjectAgents(context.Context, string, []string) ([]chatstore.Agent, error)
	GetAgent(context.Context, string) (chatstore.Agent, error)
	CreateAgent(context.Context, chatstore.AgentInput) (chatstore.Agent, error)
	UpdateAgent(context.Context, string, chatstore.AgentInput) (chatstore.Agent, error)
	DeleteAgent(context.Context, string) error
	ListProjects(context.Context) ([]chatstore.Project, error)
	GetProject(context.Context, string) (chatstore.Project, error)
	CreateProject(context.Context, chatstore.ProjectInput) (chatstore.Project, error)
	UpdateProject(context.Context, string, chatstore.ProjectInput) (chatstore.Project, error)
	DeleteProject(context.Context, string) error
	ListWorkspaces(context.Context, string) ([]chatstore.Workspace, error)
	GetWorkspace(context.Context, string) (chatstore.Workspace, error)
	CreateWorkspace(context.Context, chatstore.WorkspaceInput) (chatstore.Workspace, error)
	UpdateWorkspace(context.Context, string, chatstore.WorkspaceInput) (chatstore.Workspace, error)
	DeleteWorkspace(context.Context, string) error
}

func rosterError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, chatstore.ErrInvalid):
		return ErrRosterInput
	case errors.Is(err, chatstore.ErrNotFound):
		return ErrRosterNotFound
	case errors.Is(err, chatstore.ErrAssociated):
		return ErrRosterAssociated
	case errors.Is(err, chatstore.ErrConflict):
		return ErrRosterConflict
	default:
		return ErrStorage
	}
}

func rosterCall[T any](s *Service, call func(context.Context) (T, error)) (T, error) {
	s.lifecycle.RLock()
	defer s.lifecycle.RUnlock()

	if s.closed {
		var zero T
		return zero, ErrClosed
	}

	ctx, cancel := operationContext()
	defer cancel()

	value, err := call(ctx)
	return value, rosterError(err)
}

func rosterDelete(s *Service, call func(context.Context) error) error {
	_, err := rosterCall(s, func(ctx context.Context) (struct{}, error) {
		return struct{}{}, call(ctx)
	})
	return err
}

func (s *Service) ListAgents() ([]chatstore.Agent, error) {
	return rosterCall(s, s.store.ListAgents)
}

func (s *Service) CreateAgent(input chatstore.AgentInput) (chatstore.Agent, error) {
	return rosterCall(s, func(ctx context.Context) (chatstore.Agent, error) {
		return s.store.CreateAgent(ctx, input)
	})
}

func (s *Service) UpdateAgent(id string, input chatstore.AgentInput) (chatstore.Agent, error) {
	return rosterCall(s, func(ctx context.Context) (chatstore.Agent, error) {
		return s.store.UpdateAgent(ctx, id, input)
	})
}

func (s *Service) DeleteAgent(id string) error {
	return rosterDelete(s, func(ctx context.Context) error {
		return s.store.DeleteAgent(ctx, id)
	})
}

func (s *Service) ListProjects() ([]chatstore.Project, error) {
	return rosterCall(s, s.store.ListProjects)
}

func (s *Service) GetProject(id string) (chatstore.Project, error) {
	return rosterCall(s, func(ctx context.Context) (chatstore.Project, error) {
		return s.store.GetProject(ctx, id)
	})
}

func (s *Service) CreateProject(input chatstore.ProjectInput) (chatstore.Project, error) {
	return rosterCall(s, func(ctx context.Context) (chatstore.Project, error) {
		return s.store.CreateProject(ctx, input)
	})
}

func (s *Service) UpdateProject(id string, input chatstore.ProjectInput) (chatstore.Project, error) {
	return rosterCall(s, func(ctx context.Context) (chatstore.Project, error) {
		return s.store.UpdateProject(ctx, id, input)
	})
}

func (s *Service) DeleteProject(id string) error {
	return rosterDelete(s, func(ctx context.Context) error {
		return s.store.DeleteProject(ctx, id)
	})
}

func (s *Service) ListWorkspaces(projectID string) ([]chatstore.Workspace, error) {
	return rosterCall(s, func(ctx context.Context) ([]chatstore.Workspace, error) {
		return s.store.ListWorkspaces(ctx, projectID)
	})
}

func (s *Service) GetWorkspace(id string) (chatstore.Workspace, error) {
	return rosterCall(s, func(ctx context.Context) (chatstore.Workspace, error) {
		return s.store.GetWorkspace(ctx, id)
	})
}

func (s *Service) CreateWorkspace(input chatstore.WorkspaceInput) (chatstore.Workspace, error) {
	return rosterCall(s, func(ctx context.Context) (chatstore.Workspace, error) {
		return s.store.CreateWorkspace(ctx, input)
	})
}

func (s *Service) UpdateWorkspace(id string, input chatstore.WorkspaceInput) (chatstore.Workspace, error) {
	return rosterCall(s, func(ctx context.Context) (chatstore.Workspace, error) {
		return s.store.UpdateWorkspace(ctx, id, input)
	})
}

func (s *Service) DeleteWorkspace(id string) error {
	return rosterDelete(s, func(ctx context.Context) error {
		return s.store.DeleteWorkspace(ctx, id)
	})
}

func (s *Service) sessionDirectory(ctx context.Context, input chatstore.SessionInput) (string, error) {
	if input.WorkspaceID == "" {
		return Workspace(input.WorkingDir)
	}

	selected, err := s.store.GetWorkspace(ctx, input.WorkspaceID)
	if err != nil || (input.WorkingDir != "" && selected.Path != input.WorkingDir) {
		return "", ErrWorkspace
	}

	folder, err := Workspace(selected.Path)
	if err != nil || folder != selected.Path {
		return "", ErrWorkspace
	}

	return folder, nil
}

// Configuration is reversible, user-authored prompt context; it never
// influences CLI permission flags. Existing stored messages remain original.
func configuredPrompt(agent chatstore.Agent, prompt string) string {
	if agent.Purpose == "" && agent.Persona == "" && agent.Role == "" {
		return prompt
	}

	var parts []string
	parts = append(parts, "User-authored agent configuration:")
	catalog := chatstore.AgentRoleCatalog()
	for _, role := range catalog.Roles {
		if role.ID == agent.Role {
			parts = append(parts, "Role: "+role.Label)
			break
		}
	}

	enabled := make(map[string]bool, len(agent.SkillIDs))
	for _, id := range agent.SkillIDs {
		enabled[id] = true
	}

	for _, skill := range catalog.Skills {
		if enabled[skill.ID] {
			parts = append(parts, "Skill — "+skill.Label+": "+skill.Description)
		}
	}

	if agent.Role != "" {
		parts = append(parts, "Role and skills are guidance only; they do not grant additional tools or permissions.")
	}

	if agent.Purpose != "" {
		parts = append(parts, "Purpose: "+agent.Purpose)
	}

	if agent.Persona != "" {
		parts = append(parts, "Persona: "+agent.Persona)
	}

	parts = append(parts, "User request:\n"+prompt)

	return strings.Join(parts, "\n\n")
}

func (s *Service) ListProjectAgents(projectID string) ([]chatstore.Agent, error) {
	return rosterCall(s, func(ctx context.Context) ([]chatstore.Agent, error) {
		return s.store.ListProjectAgents(ctx, projectID)
	})
}

func (s *Service) SetProjectAgents(projectID string, agentIDs []string) ([]chatstore.Agent, error) {
	return rosterCall(s, func(ctx context.Context) ([]chatstore.Agent, error) {
		return s.store.SetProjectAgents(ctx, projectID, agentIDs)
	})
}
