package chatstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"gauas.local/clawen/internal/toolaction"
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
// and statuses with bounded safe summaries, never raw inputs/files/outputs.
func (s *Store) SaveToolActivity(ctx context.Context, turnID, toolID, category, status, action string, startedAt, updatedAt int64, details ...*toolaction.Details) error {
	if !validToolActivity(toolID, category, status) || !toolaction.Valid(toolaction.Action(action)) || startedAt <= 0 || updatedAt < startedAt || updatedAt > math.MaxInt64/int64(time.Millisecond) {
		return fmt.Errorf("%w: invalid tool activity", ErrInvalid)
	}

	encoded := ""
	if len(details) > 1 || (len(details) == 1 && !toolaction.ValidDetails(details[0])) {
		return fmt.Errorf("%w: invalid tool details", ErrInvalid)
	}
	if len(details) == 1 && details[0] != nil {
		data, err := json.Marshal(details[0])
		if err != nil {
			return fmt.Errorf("%w: invalid tool details", ErrInvalid)
		}
		encoded = string(data)
	}

	result, err := s.db.ExecContext(ctx, `INSERT INTO tool_activity
		(assistant_message_id, tool_id, category, status, action, created_at, updated_at, details)
		SELECT id, ?, ?, ?, ?, ?, ?, ? FROM messages
		WHERE turn_id = ? AND role = ? AND status = ?
		ON CONFLICT(assistant_message_id, tool_id) DO UPDATE SET status = excluded.status,
        action = CASE WHEN tool_activity.status = 'running' AND tool_activity.action = 'generic'
            THEN excluded.action ELSE tool_activity.action END,
        updated_at = CASE WHEN tool_activity.status = 'running' AND excluded.status != 'running'
            THEN MAX(tool_activity.updated_at, excluded.updated_at) ELSE tool_activity.updated_at END,
        details = CASE WHEN tool_activity.status = 'running' AND excluded.details != ''
            THEN excluded.details ELSE tool_activity.details END
        WHERE tool_activity.category = excluded.category
			AND (tool_activity.action = excluded.action OR (tool_activity.status = 'running' AND tool_activity.action = 'generic'))
			AND (tool_activity.status = 'running' OR tool_activity.status = excluded.status)`,
		toolID, category, status, action, time.UnixMilli(startedAt).UnixNano(), time.UnixMilli(updatedAt).UnixNano(), encoded, turnID, RoleAssistant, StatusRunning)
	if err != nil {
		return err
	}

	return requireTransition(result)
}

func (s *Store) ListToolActivity(ctx context.Context, sessionID string) ([]ToolActivity, error) {
	return queryList(ctx, s.db, `SELECT messages.session_id, messages.turn_id,
		tool_activity.tool_id, tool_activity.category, tool_activity.status, tool_activity.action,
        tool_activity.created_at / 1000000, tool_activity.updated_at / 1000000, tool_activity.details
		FROM messages JOIN tool_activity ON tool_activity.assistant_message_id = messages.id
		WHERE messages.session_id = ? ORDER BY messages.sequence, tool_activity.created_at, CAST(substr(tool_activity.tool_id, 6) AS INTEGER)`,
		scanToolActivity, sessionID)
}

func scanToolActivity(row scanner) (ToolActivity, error) {
	var item ToolActivity
	var encoded string
	err := row.Scan(&item.SessionID, &item.TurnID, &item.ToolID, &item.ToolCategory, &item.ToolStatus, &item.ToolAction, &item.StartedAt, &item.UpdatedAt, &encoded)
	if err != nil {
		return item, err
	}
	if encoded != "" && len(encoded) <= toolaction.MaxDetailBytes {
		var detail toolaction.Details
		if json.Unmarshal([]byte(encoded), &detail) == nil && toolaction.ValidDetails(&detail) {
			item.ToolDetails = &detail
		}
	}
	return item, nil
}

func finishPendingTools(ctx context.Context, tx *sql.Tx, turnID string, status Status) error {
	toolStatus := "failed"
	if status == StatusCancelled {
		toolStatus = "cancelled"
	}

	_, err := tx.ExecContext(ctx, `UPDATE tool_activity SET status = ?, updated_at = CASE WHEN updated_at > 0 THEN MAX(updated_at, ?) ELSE 0 END
		WHERE status = 'running' AND assistant_message_id =
		(SELECT id FROM messages WHERE turn_id = ? AND role = ?)`, toolStatus, time.Now().UnixNano(), turnID, RoleAssistant)

	return err
}
