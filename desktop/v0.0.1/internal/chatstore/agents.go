package chatstore

import (
	"context"
	"fmt"
	"strings"
	"time"
)

const agentColumns = `id, name, avatar, purpose, persona, provider, permission_mode, legacy, created_at, updated_at`

func normalizeAgent(input AgentInput) (AgentInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	input.Purpose = strings.TrimSpace(input.Purpose)
	input.Persona = strings.TrimSpace(input.Persona)

	if !validName(input.Name) || !validText(input.Purpose, maxPurposeBytes) || !validText(input.Persona, maxPersonaBytes) {
		return AgentInput{}, fmt.Errorf("%w: invalid agent name, purpose or persona", ErrInvalid)
	}

	switch input.Avatar {
	case "black", "orange", "cat4", "calico", "cat5", "cat6":
	default:
		return AgentInput{}, fmt.Errorf("%w: unsupported mascot", ErrInvalid)
	}

	switch input.Provider {
	case "", "codex", "claude":
	default:
		return AgentInput{}, fmt.Errorf("%w: unsupported agent provider", ErrInvalid)
	}

	if input.PermissionMode == "" {
		input.PermissionMode = PermissionReadOnly
	}

	if input.PermissionMode != PermissionReadOnly {
		return AgentInput{}, fmt.Errorf("%w: only read-only agent permissions are supported", ErrInvalid)
	}

	return input, nil
}

func (s *Store) ListAgents(ctx context.Context) ([]Agent, error) {
	return queryList(ctx, s.db, "SELECT "+agentColumns+" FROM agents ORDER BY name COLLATE NOCASE, id", scanAgent)
}

func (s *Store) GetAgent(ctx context.Context, id string) (Agent, error) {
	return getAgent(ctx, s.db, id)
}

func getAgent(ctx context.Context, db queryer, id string) (Agent, error) {
	agent, err := scanAgent(db.QueryRowContext(ctx, "SELECT "+agentColumns+" FROM agents WHERE id = ?", id))
	return agent, scanError(err)
}

func (s *Store) CreateAgent(ctx context.Context, input AgentInput) (Agent, error) {
	input, err := normalizeAgent(input)
	if err != nil {
		return Agent{}, err
	}

	id, err := newID()
	if err != nil {
		return Agent{}, err
	}

	now := time.Now().UTC().UnixNano()
	row := s.db.QueryRowContext(ctx, `INSERT INTO agents
		(id, name, avatar, purpose, persona, provider, permission_mode, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING `+agentColumns,
		id, input.Name, input.Avatar, input.Purpose, input.Persona, input.Provider,
		input.PermissionMode, now, now)

	return scanAgent(row)
}

func (s *Store) UpdateAgent(ctx context.Context, id string, input AgentInput) (Agent, error) {
	input, err := normalizeAgent(input)
	if err != nil {
		return Agent{}, err
	}

	row := s.db.QueryRowContext(ctx, `UPDATE agents SET name = ?, avatar = ?, purpose = ?,
		persona = ?, provider = ?, permission_mode = ?, updated_at = ?
		WHERE id = ? RETURNING `+agentColumns, input.Name, input.Avatar, input.Purpose,
		input.Persona, input.Provider, input.PermissionMode, time.Now().UTC().UnixNano(), id)

	agent, err := scanAgent(row)
	return agent, scanError(err)
}

func (s *Store) DeleteAgent(ctx context.Context, id string) error {
	return deleteGuarded(ctx, s.db, id, `DELETE FROM agents WHERE id = ? AND NOT EXISTS
		(SELECT 1 FROM sessions WHERE agent_id = agents.id)
  AND NOT EXISTS (SELECT 1 FROM team_runs WHERE lead_agent_id=agents.id)
  AND NOT EXISTS (SELECT 1 FROM team_tasks WHERE worker_agent_id=agents.id) RETURNING id`,
		"SELECT 1 FROM agents WHERE id = ?")
}

func scanAgent(row scanner) (Agent, error) {
	var agent Agent
	var created, updated int64
	err := row.Scan(&agent.ID, &agent.Name, &agent.Avatar, &agent.Purpose, &agent.Persona,
		&agent.Provider, &agent.PermissionMode, &agent.Legacy, &created, &updated)
	agent.CreatedAt = timestamp(created)
	agent.UpdatedAt = timestamp(updated)

	return agent, err
}
