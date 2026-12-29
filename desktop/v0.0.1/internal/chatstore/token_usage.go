package chatstore

import (
	"context"
	"encoding/json"
	"fmt"

	"gauas.local/clawen/internal/tokenusage"
)

// FinishTurnWithUsage saves the exact terminal summary in the same transaction
// as assistant and session completion. Failed or interrupted turns have no
// authoritative completed summary. Legacy callers keep FinishTurn.
func (s *Store) FinishTurnWithUsage(ctx context.Context, turnID string, status Status, message string, usage *tokenusage.Totals) error {
	if usage == nil {
		return s.FinishTurn(ctx, turnID, status, message)
	}

	if status != StatusCompleted || message != "" || !usage.Valid() {
		return fmt.Errorf("%w: invalid completed token usage", ErrInvalid)
	}

	data, err := json.Marshal(usage)
	if err != nil {
		return fmt.Errorf("%w: invalid token usage", ErrInvalid)
	}

	return s.updateTurn(ctx, turnID, status, `UPDATE messages
		SET error = '', status = ?, token_usage = ?, updated_at = ?
		WHERE turn_id = ? AND role = ? AND status = ?
		RETURNING session_id`, status, string(data))
}

func decodeTokenUsage(encoded string) *tokenusage.Totals {
	if encoded == "" {
		return nil
	}

	var usage tokenusage.Totals
	if json.Unmarshal([]byte(encoded), &usage) != nil || !usage.Valid() {
		return nil
	}

	return &usage
}
