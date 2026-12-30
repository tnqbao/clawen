package chatstore

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

const agentColumns = `id, name, avatar, purpose, persona, provider, permission_mode, legacy, created_at, updated_at, role, skills_json`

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

	input, err = normalizeRoleSkills(input, nil)
	if err != nil {
		return Agent{}, err
	}
	skills, err := json.Marshal(input.SkillIDs)
	if err != nil {
		return Agent{}, err
	}
	id, err := newID()
	if err != nil {
		return Agent{}, err
	}

	now := time.Now().UTC().UnixNano()
	row := s.db.QueryRowContext(ctx, `INSERT INTO agents
		(id, name, avatar, purpose, persona, provider, permission_mode, created_at, updated_at, role, skills_json)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING `+agentColumns,
		id, input.Name, input.Avatar, input.Purpose, input.Persona, input.Provider,
		input.PermissionMode, now, now, input.Role, string(skills))

	return scanAgent(row)
}

func (s *Store) UpdateAgent(ctx context.Context, id string, input AgentInput) (Agent, error) {
	input, err := normalizeAgent(input)
	if err != nil {
		return Agent{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Agent{}, err
	}
	defer tx.Rollback()

	previous, err := getAgent(ctx, tx, id)
	if err != nil {
		return Agent{}, err
	}

	input, err = normalizeRoleSkills(input, &previous)
	if err != nil {
		return Agent{}, err
	}

	skills, err := json.Marshal(input.SkillIDs)
	if err != nil {
		return Agent{}, err
	}

	row := tx.QueryRowContext(ctx, `UPDATE agents SET name = ?, avatar = ?, purpose = ?,
        persona = ?, provider = ?, permission_mode = ?, updated_at = ?, role = ?, skills_json = ?
        WHERE id = ? RETURNING `+agentColumns, input.Name, input.Avatar, input.Purpose,
		input.Persona, input.Provider, input.PermissionMode, time.Now().UTC().UnixNano(), input.Role, string(skills), id)

	agent, err := scanAgent(row)
	if err != nil {
		return Agent{}, scanError(err)
	}

	return agent, tx.Commit()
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
	var skills string
	err := row.Scan(&agent.ID, &agent.Name, &agent.Avatar, &agent.Purpose, &agent.Persona,
		&agent.Provider, &agent.PermissionMode, &agent.Legacy, &created, &updated, &agent.Role, &skills)
	if err != nil {
		return Agent{}, err
	}
	if err := json.Unmarshal([]byte(skills), &agent.SkillIDs); err != nil {
		return Agent{}, err
	}
	if _, ok := roleByID(agent.Role); !ok || agent.SkillIDs == nil {
		return Agent{}, fmt.Errorf("%w: invalid stored role or skills", ErrInvalid)
	}
	if err := validateSkillIDs(agent.SkillIDs); err != nil {
		return Agent{}, err
	}
	agent.CreatedAt = timestamp(created)
	agent.UpdatedAt = timestamp(updated)

	return agent, err
}
