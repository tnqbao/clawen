package chatstore

import (
	"context"
	"fmt"
)

// The existing UNIQUE(turn_id, role) index selects at most one row. CASE
// expressions keep streaming text off the scheduler polling path.
const teamAssistantTurnQuery = `SELECT id, session_id, turn_id, role,
	CASE WHEN status = ? THEN '' ELSE content END,
	CASE WHEN status = ? THEN '' ELSE error END,
	status, sequence, created_at, updated_at, model, effort, token_usage
	FROM messages WHERE session_id = ? AND turn_id = ? AND role = ?`

// TeamAssistantTurn returns the exact assistant status and only its terminal
// result. It never retrieves the user prompt or materializes streaming text.
// Status and terminal payload are read in the same SQLite snapshot.
func (s *Store) TeamAssistantTurn(ctx context.Context, sessionID, turnID string) (Message, error) {
	message, err := scanMessage(s.db.QueryRowContext(ctx, teamAssistantTurnQuery,
		StatusRunning, StatusRunning, sessionID, turnID, RoleAssistant))
	if err != nil {
		return Message{}, fmt.Errorf("get team assistant turn: %w", scanError(err))
	}

	return message, nil
}

const teamAssistantPreviewLimit = 64*1024 + 1

// TeamAssistantPreview is an internal, bounded read of one exact assistant
// turn. The coordinator decodes its own protocol before exposing any text.
func (s *Store) TeamAssistantPreview(ctx context.Context, sessionID, turnID string) (Message, error) {
	const query = `SELECT id, session_id, turn_id, role, substr(content,1,?), error,
		status, sequence, created_at, updated_at, model, effort, token_usage
		FROM messages WHERE session_id = ? AND turn_id = ? AND role = ?`
	message, err := scanMessage(s.db.QueryRowContext(ctx, query, teamAssistantPreviewLimit, sessionID, turnID, RoleAssistant))
	if err != nil {
		return Message{}, fmt.Errorf("get team assistant preview: %w", scanError(err))
	}
	return message, nil
}
