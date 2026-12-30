package chatstore

import (
	"context"
	"fmt"
	"strings"
)

const MaxProjectAgents = 32

func (s *Store) ListProjectAgents(ctx context.Context, projectID string) ([]Agent, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}

	defer tx.Rollback()
	if _, err := getProject(ctx, tx, projectID); err != nil {
		return nil, err
	}

	agents, err := listProjectAgents(ctx, tx, projectID)
	if err != nil {
		return nil, err
	}

	return agents, tx.Commit()
}

func listProjectAgents(ctx context.Context, db rowsQueryer, id string) ([]Agent, error) {
	return queryList(ctx, db, "SELECT "+agentColumns+" FROM agents WHERE id IN (SELECT agent_id FROM project_agents WHERE project_id = ?) ORDER BY name COLLATE NOCASE, id", scanAgent, id)
}

// SetProjectAgents replaces only the named project's explicit membership. An
// empty roster is valid; agent profiles and existing conversations are untouched.
func (s *Store) SetProjectAgents(ctx context.Context, projectID string, agentIDs []string) ([]Agent, error) {
	if len(agentIDs) > MaxProjectAgents {
		return nil, fmt.Errorf("%w: too many project agents", ErrInvalid)
	}

	seen := make(map[string]bool, len(agentIDs))
	for _, id := range agentIDs {
		if id == "" || seen[id] {
			return nil, fmt.Errorf("%w: invalid or duplicate project agent", ErrInvalid)
		}

		seen[id] = true
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}

	defer tx.Rollback()
	if _, err := getProject(ctx, tx, projectID); err != nil {
		return nil, err
	}

	if _, err := tx.ExecContext(ctx, "DELETE FROM project_agents WHERE project_id = ?", projectID); err != nil {
		return nil, err
	}

	if len(agentIDs) > 0 {
		args := make([]any, 1, len(agentIDs)+1)
		args[0] = projectID
		for _, id := range agentIDs {
			args = append(args, id)
		}

		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(agentIDs)), ",")
		result, err := tx.ExecContext(ctx, "INSERT INTO project_agents(project_id, agent_id) SELECT ?, id FROM agents WHERE id IN ("+placeholders+")", args...)
		if err != nil {
			return nil, err
		}

		count, err := result.RowsAffected()
		if err != nil {
			return nil, err
		}

		if count != int64(len(agentIDs)) {
			return nil, ErrNotFound
		}
	}

	agents, err := listProjectAgents(ctx, tx, projectID)
	if err != nil {
		return nil, err
	}

	return agents, tx.Commit()
}
