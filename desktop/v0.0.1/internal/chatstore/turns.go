package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

const maxTitleRunes = 80

// StartTurn atomically reserves the session and creates a completed user
// message followed by a running assistant message. Only one turn per session
// can be running at a time, including across SQLite connections.
func (s *Store) StartTurn(ctx context.Context, sessionID, prompt string) (Turn, error) {
	return s.startTurn(ctx, sessionID, prompt, nil)
}

// StartTurnWithModelOptions binds admission to the exact selection prepared by
// the runtime, preventing a concurrent settings change from altering evidence.
func (s *Store) StartTurnWithModelOptions(ctx context.Context, sessionID, prompt, model, effort string) (Turn, error) {
	return s.startTurn(ctx, sessionID, prompt, &Session{Model: model, Effort: effort})
}

func (s *Store) startTurn(ctx context.Context, sessionID, prompt string, expected *Session) (Turn, error) {
	if strings.TrimSpace(prompt) == "" {
		return Turn{}, fmt.Errorf("%w: prompt required", ErrInvalid)
	}

	turn, err := newTurn(sessionID, prompt)
	if err != nil {
		return Turn{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Turn{}, fmt.Errorf("begin turn: %w", err)
	}
	defer tx.Rollback()

	now := turn.User.CreatedAt.UnixNano()
	result, err := tx.ExecContext(ctx, `UPDATE sessions
		SET status = ?, updated_at = ?,
			title = CASE WHEN title = '' THEN ? ELSE title END
		WHERE id = ? AND status != ?`,
		StatusRunning, now, promptTitle(prompt), sessionID, StatusRunning)
	if err != nil {
		return Turn{}, fmt.Errorf("reserve session: %w", err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return Turn{}, fmt.Errorf("count reserved sessions: %w", err)
	}

	if affected != 1 {
		return Turn{}, sessionTransitionError(ctx, tx, sessionID)
	}

	var model, effort string
	if err := tx.QueryRowContext(ctx, "SELECT model, effort FROM sessions WHERE id = ?", sessionID).Scan(&model, &effort); err != nil {
		return Turn{}, err
	}

	if expected != nil && (model != expected.Model || effort != expected.Effort) {
		return Turn{}, fmt.Errorf("%w: model options changed; retry", ErrConflict)
	}

	turn.User.Model, turn.User.Effort = model, effort
	turn.Assistant.Model, turn.Assistant.Effort = model, effort

	var next int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(sequence), 0) + 1
		FROM messages WHERE session_id = ?`, sessionID).Scan(&next); err != nil {
		return Turn{}, fmt.Errorf("reserve message sequence: %w", err)
	}

	turn.User.Sequence = next
	turn.Assistant.Sequence = next + 1

	for _, message := range []Message{turn.User, turn.Assistant} {
		if err := insertMessage(ctx, tx, message); err != nil {
			return Turn{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return Turn{}, fmt.Errorf("commit turn: %w", err)
	}

	return turn, nil
}

func newTurn(sessionID, prompt string) (Turn, error) {
	turnID, err := newID()
	if err != nil {
		return Turn{}, err
	}

	userID, err := newID()
	if err != nil {
		return Turn{}, err
	}

	assistantID, err := newID()
	if err != nil {
		return Turn{}, err
	}

	now := time.Now().UTC()
	return Turn{
		ID:        turnID,
		SessionID: sessionID,
		User: Message{
			ID: userID, SessionID: sessionID, TurnID: turnID,
			Role: RoleUser, Content: prompt, Status: StatusCompleted,
			CreatedAt: now, UpdatedAt: now,
		},
		Assistant: Message{
			ID: assistantID, SessionID: sessionID, TurnID: turnID,
			Role: RoleAssistant, Status: StatusRunning,
			CreatedAt: now, UpdatedAt: now,
		},
	}, nil
}

func promptTitle(prompt string) string {
	title := []rune(strings.Join(strings.Fields(prompt), " "))
	if len(title) > maxTitleRunes {
		title = title[:maxTitleRunes]
	}

	return string(title)
}

func sessionTransitionError(ctx context.Context, tx *sql.Tx, sessionID string) error {
	var exists int
	err := tx.QueryRowContext(ctx, "SELECT 1 FROM sessions WHERE id = ?", sessionID).Scan(&exists)
	if err != nil {
		return fmt.Errorf("reserve session: %w", scanError(err))
	}

	return fmt.Errorf("%w: session already has a running turn", ErrConflict)
}

func insertMessage(ctx context.Context, tx *sql.Tx, message Message) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO messages (
		id, session_id, turn_id, role, content, error, status, sequence, created_at, updated_at, model, effort
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		message.ID, message.SessionID, message.TurnID, message.Role, message.Content,
		message.Error, message.Status, message.Sequence,
		message.CreatedAt.UnixNano(), message.UpdatedAt.UnixNano(), message.Model, message.Effort)
	if err != nil {
		return fmt.Errorf("insert message: %w", err)
	}

	return nil
}

// AppendAssistant persists one streaming chunk in call order.
// It rejects writes from a process whose turn has already reached a final state.
func (s *Store) AppendAssistant(ctx context.Context, turnID, delta string) error {
	if delta == "" {
		return nil
	}

	return s.updateTurn(ctx, turnID, StatusRunning, `UPDATE messages
		SET content = content || ?, updated_at = ?
		WHERE turn_id = ? AND role = ? AND status = ?
		RETURNING session_id`, delta)
}

// SaveProviderSession persists the CLI resume ID as soon as it becomes known.
// A completed, cancelled or otherwise stale turn cannot overwrite a resume ID.
func (s *Store) SaveProviderSession(ctx context.Context, turnID, providerSessionID string) error {
	if strings.TrimSpace(providerSessionID) == "" {
		return fmt.Errorf("%w: provider session ID required", ErrInvalid)
	}

	result, err := s.db.ExecContext(ctx, `UPDATE sessions
		SET provider_session_id = ?, updated_at = ?
		WHERE status = ? AND id = (
			SELECT session_id FROM messages WHERE turn_id = ? AND role = ? AND status = ?
		)`, providerSessionID, time.Now().UTC().UnixNano(), StatusRunning,
		turnID, RoleAssistant, StatusRunning)
	if err != nil {
		return fmt.Errorf("save provider session: %w", err)
	}

	return requireTransition(result)
}

// FinishTurn atomically persists the final assistant state and session state.
// It never discards partial output. Pass a sanitized, user-facing error message.
func (s *Store) FinishTurn(ctx context.Context, turnID string, status Status, errorMessage string) error {
	if !status.terminal() {
		return fmt.Errorf("%w: terminal status required", ErrInvalid)
	}

	if status == StatusCompleted && errorMessage != "" {
		return fmt.Errorf("%w: completed turn cannot have an error", ErrInvalid)
	}

	return s.updateTurn(ctx, turnID, status, `UPDATE messages
		SET error = ?, status = ?, updated_at = ?
		WHERE turn_id = ? AND role = ? AND status = ?
		RETURNING session_id`, errorMessage, status)
}

func (s *Store) updateTurn(ctx context.Context, turnID string, status Status, statement string, values ...any) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin turn update: %w", err)
	}
	defer tx.Rollback()

	now := time.Now().UTC().UnixNano()
	values = append(values, now, turnID, RoleAssistant, StatusRunning)
	var sessionID string
	err = tx.QueryRowContext(ctx, statement, values...).Scan(&sessionID)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("%w: turn is not running", ErrConflict)
	}

	if err != nil {
		return fmt.Errorf("update assistant message: %w", err)
	}

	if status.terminal() {
		if err := finishPendingTools(ctx, tx, turnID, status); err != nil {
			return err
		}
	}

	result, err := tx.ExecContext(ctx, "UPDATE sessions SET status = ?, updated_at = ? WHERE id = ? AND status = ?",
		status, now, sessionID, StatusRunning)
	if err != nil {
		return fmt.Errorf("update session state: %w", err)
	}

	if err := requireTransition(result); err != nil {
		return err
	}

	return tx.Commit()
}

func requireTransition(result sql.Result) error {
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("count updated rows: %w", err)
	}

	if affected != 1 {
		return fmt.Errorf("%w: turn is not running", ErrConflict)
	}

	return nil
}

// RecoverInterrupted marks unfinished turns from a previous app invocation as
// interrupted. Run this once when the caller has exclusive runtime ownership.
// The transaction preserves partial output and any saved CLI resume ID.
func (s *Store) RecoverInterrupted(ctx context.Context) (int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin recovery: %w", err)
	}
	defer tx.Rollback()

	now := time.Now().UTC().UnixNano()
	if _, err := tx.ExecContext(ctx, "UPDATE tool_activity SET status = 'failed', updated_at = CASE WHEN updated_at > 0 THEN MAX(updated_at, ?) ELSE 0 END WHERE status = 'running'", time.Now().UnixNano()); err != nil {
		return 0, fmt.Errorf("recover tool activity: %w", err)
	}

	result, err := tx.ExecContext(ctx, `UPDATE messages
		SET status = ?, error = ?, updated_at = ?
		WHERE role = ? AND status = ?`, StatusInterrupted, "Agent run interrupted", now,
		RoleAssistant, StatusRunning)
	if err != nil {
		return 0, fmt.Errorf("recover assistant messages: %w", err)
	}

	count, err := result.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("count interrupted messages: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `UPDATE sessions SET status = ?, updated_at = ?
		WHERE status = ?`, StatusInterrupted, now, StatusRunning); err != nil {
		return 0, fmt.Errorf("recover sessions: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit recovery: %w", err)
	}

	return count, nil
}
