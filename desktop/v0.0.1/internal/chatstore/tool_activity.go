package chatstore

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"
)

func validToolActivity(toolID, category, status string) bool {
	number, ok := strings.CutPrefix(toolID, "tool-")
	if !ok {
		return false
	}

	index, err := strconv.Atoi(number)
	if err != nil || index < 1 || index > 1024 || strconv.Itoa(index) != number {
		return false
	}

	switch category {
	case "command", "file", "search", "web", "mcp", "tool":
	default:
		return false
	}

	switch status {
	case "running", "completed", "failed", "cancelled":
		return true
	default:
		return false
	}
}

// SaveToolActivity persists only canonical synthetic IDs, redacted categories
// and statuses. Raw tool names, inputs, paths and outputs are never stored.
func (s *Store) SaveToolActivity(ctx context.Context, turnID, toolID, category, status string) error {
	if !validToolActivity(toolID, category, status) {
		return fmt.Errorf("%w: invalid tool activity", ErrInvalid)
	}

	result, err := s.db.ExecContext(ctx, `INSERT INTO tool_activity
		(assistant_message_id, tool_id, category, status, created_at)
		SELECT id, ?, ?, ?, ? FROM messages
		WHERE turn_id = ? AND role = ? AND status = ?
		ON CONFLICT(assistant_message_id, tool_id) DO UPDATE SET status = excluded.status
		WHERE tool_activity.category = excluded.category
			AND (tool_activity.status = 'running' OR tool_activity.status = excluded.status)`,
		toolID, category, status, time.Now().UTC().UnixNano(), turnID, RoleAssistant, StatusRunning)
	if err != nil {
		return err
	}

	return requireTransition(result)
}

func (s *Store) ListToolActivity(ctx context.Context, sessionID string) ([]ToolActivity, error) {
	return queryList(ctx, s.db, `SELECT messages.session_id, messages.turn_id,
		tool_activity.tool_id, tool_activity.category, tool_activity.status
		FROM messages JOIN tool_activity ON tool_activity.assistant_message_id = messages.id
		WHERE messages.session_id = ? ORDER BY messages.sequence, tool_activity.created_at, tool_activity.tool_id`,
		scanToolActivity, sessionID)
}

func scanToolActivity(row scanner) (ToolActivity, error) {
	var item ToolActivity
	err := row.Scan(&item.SessionID, &item.TurnID, &item.ToolID, &item.ToolCategory, &item.ToolStatus)
	return item, err
}

func finishPendingTools(ctx context.Context, tx *sql.Tx, turnID string, status Status) error {
	toolStatus := "failed"
	if status == StatusCancelled {
		toolStatus = "cancelled"
	}

	_, err := tx.ExecContext(ctx, `UPDATE tool_activity SET status = ?
		WHERE status = 'running' AND assistant_message_id =
		(SELECT id FROM messages WHERE turn_id = ? AND role = ?)`, toolStatus, turnID, RoleAssistant)

	return err
}
