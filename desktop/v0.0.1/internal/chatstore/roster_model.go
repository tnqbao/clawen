package chatstore

import (
	"errors"
	"time"
)

const PermissionReadOnly = "read-only"

var ErrAssociated = errors.New("chatstore: record has associated conversations or workspaces")

type AgentInput struct {
	Name           string   `json:"name"`
	Avatar         string   `json:"avatar"`
	Purpose        string   `json:"purpose"`
	Persona        string   `json:"persona"`
	Provider       string   `json:"provider"`
	PermissionMode string   `json:"permissionMode"`
	Role           string   `json:"role"`
	SkillIDs       []string `json:"skillIds"`
}

type Agent struct {
	ID string `json:"id"`
	AgentInput
	Legacy    bool      `json:"legacy"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type ProjectInput struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	RootDir     string `json:"rootDir"`
}

type Project struct {
	ID string `json:"id"`
	ProjectInput
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type WorkspaceInput struct {
	Name      string `json:"name"`
	ProjectID string `json:"projectId"`
	Path      string `json:"path"`
}

type Workspace struct {
	ID string `json:"id"`
	WorkspaceInput
	Legacy    bool      `json:"legacy"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}
