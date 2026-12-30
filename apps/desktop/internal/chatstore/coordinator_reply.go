package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

const MaxCoordinatorReplyBytes = 8 * 1024

// CoordinatorReply links a completed internal decision to the ordinary chat
// whose exact state was read before launching that decision.
type CoordinatorReply struct {
	SourceSessionID, PlannerSessionID, PlannerTurnID string
	SourceUpdatedAt                                  time.Time
	Goal, Answer                                     string
}

// CommitCoordinatorReply projects a real, completed provider response into the
// source transcript without a second inference. The original internal planner
// remains intact, including its provider usage and tool evidence.
func (s *Store) CommitCoordinatorReply(ctx context.Context, input CoordinatorReply) error {
	if strings.TrimSpace(input.Goal) == "" || strings.TrimSpace(input.Answer) == "" ||
		len(input.Goal) > MaxCoordinatorReplyBytes || len(input.Answer) > MaxCoordinatorReplyBytes ||
		!utf8.ValidString(input.Goal) || !utf8.ValidString(input.Answer) {
		return ErrInvalid
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	source, err := getSession(ctx, tx, input.SourceSessionID)
	if err != nil {
		return err
	}
	planner, err := getSession(ctx, tx, input.PlannerSessionID)
	if err != nil {
		return err
	}
	if source.TeamManaged || source.Personal || source.HostID != "" || !planner.TeamManaged ||
		source.ID == planner.ID || source.AgentID != planner.AgentID ||
		source.WorkspaceID == "" || source.WorkspaceID != planner.WorkspaceID ||
		source.ProjectID == "" || source.ProjectID != planner.ProjectID {
		return ErrInvalid
	}

	// Source turn identity derives from the original internal turn ID.
	// Collection cannot duplicate a reply after a lost acknowledgement.
	// Native provider turns use UUIDs, not this namespace.
	turnID := "coordinator-" + input.PlannerTurnID
	var existingID, existingContent string
	err = tx.QueryRowContext(ctx, "SELECT session_id,content FROM messages WHERE turn_id=? AND role=?", turnID, RoleAssistant).Scan(&existingID, &existingContent)
	if err == nil {
		if existingID != source.ID || existingContent != input.Answer {
			return ErrConflict
		}
		return tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	if source.Status == StatusRunning || !source.UpdatedAt.Equal(input.SourceUpdatedAt) ||
		source.Provider != planner.Provider || source.Model != planner.Model || source.Effort != planner.Effort {
		return ErrConflict
	}
	if _, err := resolveCoordinatorSource(ctx, tx, SessionInput{AgentID: source.AgentID, WorkspaceID: source.WorkspaceID}, CoordinatorSource{SessionID: source.ID}); err != nil {
		return err
	}
	var terminal Status
	var startedAt, finishedAt int64
	err = tx.QueryRowContext(ctx, "SELECT status,created_at,updated_at FROM messages WHERE session_id=? AND turn_id=? AND role=?", planner.ID, input.PlannerTurnID, RoleAssistant).Scan(&terminal, &startedAt, &finishedAt)
	if err != nil || terminal != StatusCompleted {
		return ErrInvalid
	}

	turn, err := newTurn(source.ID, input.Goal)
	if err != nil {
		return err
	}
	turn.ID, turn.User.TurnID, turn.Assistant.TurnID = turnID, turnID, turnID
	committedAt := turn.Assistant.UpdatedAt
	turn.User.CreatedAt, turn.User.UpdatedAt = time.Unix(0, startedAt).UTC(), time.Unix(0, startedAt).UTC()
	turn.Assistant.CreatedAt, turn.Assistant.UpdatedAt = turn.User.CreatedAt, time.Unix(0, finishedAt).UTC()
	turn.User.Model, turn.User.Effort = planner.Model, planner.Effort
	turn.Assistant.Model, turn.Assistant.Effort = planner.Model, planner.Effort
	turn.Assistant.Content, turn.Assistant.Status = input.Answer, StatusCompleted
	var next int64
	if err := tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(sequence),0)+1 FROM messages WHERE session_id=?", source.ID).Scan(&next); err != nil {
		return err
	}
	turn.User.Sequence, turn.Assistant.Sequence = next, next+1
	for _, message := range []Message{turn.User, turn.Assistant} {
		if err := insertMessage(ctx, tx, message); err != nil {
			return err
		}
	}

	// A previous provider session cannot know about the projected turn.
	// Force a fresh provider continuation using bounded visible history.
	result, err := tx.ExecContext(ctx, "UPDATE sessions SET status=?,updated_at=?,provider_session_id='',title=CASE WHEN title='' THEN ? ELSE title END WHERE id=? AND updated_at=? AND status!=?",
		StatusCompleted, committedAt.UnixNano(), promptTitle(input.Goal), source.ID, source.UpdatedAt.UnixNano(), StatusRunning)
	if err != nil {
		return fmt.Errorf("commit coordinator reply: %w", err)
	}
	if err := requireTransition(result); err != nil {
		return err
	}
	return tx.Commit()
}

// ProjectOutcome is bounded evidence from a previous actual delegation, not
// a fabricated coordinator response. Raw tool state and approvals are omitted.
type ProjectOutcome struct {
	WorkerAgentID string `json:"workerAgentId"`
	Goal          string `json:"goalExcerpt"`
	Status        string `json:"status"`
	Result        string `json:"resultExcerpt,omitempty"`
	Error         string `json:"errorExcerpt,omitempty"`
}

func (s *Store) ReadProjectOutcomes(ctx context.Context, sessionID string) ([]ProjectOutcome, error) {
	const recentOutcomes = 6
	const excerptCharacters = 512
	return queryList(ctx, s.db, `SELECT t.worker_agent_id,substr(t.goal,1,?),t.status,
		substr(t.result,1,?),substr(t.error,1,?) FROM team_runs r
		JOIN team_tasks t ON t.run_id=r.id
		WHERE r.source_session_id=? AND t.status IN ('completed','failed','cancelled','interrupted','report-ready','acknowledged')
		ORDER BY r.created_at DESC,r.id,t.position LIMIT ?`, func(row scanner) (ProjectOutcome, error) {
		var item ProjectOutcome
		err := row.Scan(&item.WorkerAgentID, &item.Goal, &item.Status, &item.Result, &item.Error)
		return item, err
	}, excerptCharacters, excerptCharacters, 128, sessionID, recentOutcomes)
}
