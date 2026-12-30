package chatstore

import (
	"context"
	"fmt"
)

// CoordinatorSource is an internal, ownership-checked link. A planning turn
// inherits an ordinary chat; a report inherits only its own linked planner.
type CoordinatorSource struct {
	SessionID   string
	ReportRunID string
}

func supportedTeamProvider(provider string) bool {
	return provider == "codex" || provider == "claude"
}

func (s *Store) ResolveCoordinatorSource(ctx context.Context, input SessionInput, source CoordinatorSource) (Session, error) {
	return resolveCoordinatorSource(ctx, s.db, input, source)
}

func resolveCoordinatorSource(ctx context.Context, db teamReader, input SessionInput, source CoordinatorSource) (Session, error) {
	if source.SessionID == "" {
		return Session{}, ErrInvalid
	}
	session, err := getSession(ctx, db, source.SessionID)
	if err != nil {
		return Session{}, err
	}
	if session.Personal || session.HostID != "" || session.ProjectID == "" || session.WorkspaceID != input.WorkspaceID || session.AgentID != input.AgentID ||
		!supportedTeamProvider(session.Provider) || !validModelOptions(session.Model, session.Effort) {
		return Session{}, ErrInvalid
	}

	agent, err := getAgent(ctx, db, input.AgentID)
	if err != nil {
		return Session{}, err
	}
	if !eligibleCoordinator(agent) {
		return Session{}, ErrInvalid
	}
	var member bool
	err = db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM project_agents WHERE project_id=? AND agent_id=?)", session.ProjectID, session.AgentID).Scan(&member)
	if err != nil {
		return Session{}, err
	}
	if !member {
		return Session{}, ErrInvalid
	}

	if source.ReportRunID == "" {
		if session.TeamManaged {
			return Session{}, ErrInvalid
		}
		return session, nil
	}
	if !session.TeamManaged || session.Status != StatusCompleted {
		return Session{}, ErrInvalid
	}
	var planner bool
	err = db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM team_runs
		WHERE id=? AND lead_session_id=? AND lead_agent_id=? AND workspace_id=? AND project_routed=1
		AND report_session_id IS NULL AND status IN ('completed','failed','interrupted'))`,
		source.ReportRunID, session.ID, session.AgentID, session.WorkspaceID).Scan(&planner)
	if err != nil {
		return Session{}, err
	}
	if !planner {
		return Session{}, fmt.Errorf("%w: report must inherit its own completed team planner", ErrInvalid)
	}
	return session, nil
}

// CreateCoordinatorSession atomically revalidates source ownership and its exact
// selected provider/model/effort. A concurrent settings change cannot substitute
// a different provider between preparation and persistence.
func (s *Store) CreateCoordinatorSession(ctx context.Context, input SessionInput, source CoordinatorSource) (Session, error) {
	if source.SessionID == "" || input.WorkspaceID == "" {
		return Session{}, ErrInvalid
	}
	return s.createSession(ctx, input, "", true, nil, source)
}

func validateTeamSessionProvider(ctx context.Context, db teamReader, agent Agent, input SessionInput, source CoordinatorSource) error {
	if !supportedTeamProvider(input.Provider) {
		return ErrInvalid
	}
	if source.SessionID == "" {
		if agent.Provider != input.Provider {
			return fmt.Errorf("%w: configured worker provider required", ErrInvalid)
		}
		return nil
	}

	selected, err := resolveCoordinatorSource(ctx, db, input, source)
	if err != nil {
		return err
	}
	if input.Provider != selected.Provider || input.Model != selected.Model || input.Effort != selected.Effort {
		return fmt.Errorf("%w: selected coordinator chat options changed", ErrConflict)
	}
	return nil
}
