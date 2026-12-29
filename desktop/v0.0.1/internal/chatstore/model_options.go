package chatstore

import (
	"context"
	"fmt"
	"regexp"
	"time"
)

var modelOptionPattern = regexp.MustCompile(`^[a-z][a-z0-9.-]{0,79}$`)

// The store validates shape; the runtime validates membership in the
// provider's current capability catalog before starting external execution.
func validModelOptions(model, effort string) bool {
	if model == "" {
		return effort == ""
	}

	if !modelOptionPattern.MatchString(model) {
		return false
	}

	switch effort {
	case "", "low", "medium", "high", "xhigh", "max":
		return true
	default:
		return false
	}
}

// SetSessionModelOptions is deliberately unavailable on a live provider
// session: an empty override on resume would silently inherit old choices.
// A fresh conversation is the explicit boundary for changing selection.
func (s *Store) SetSessionModelOptions(ctx context.Context, sessionID, model, effort string) (Session, error) {
	if !validModelOptions(model, effort) {
		return Session{}, fmt.Errorf("%w: invalid model options", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Session{}, err
	}
	defer tx.Rollback()

	session, err := scanSession(tx.QueryRowContext(ctx, "SELECT "+forkReadColumns+forkReadJoin+" WHERE sessions.id = ?", sessionID), true)
	if err != nil {
		return Session{}, scanError(err)
	}

	if session.TeamManaged || session.Status == StatusRunning {
		return Session{}, ErrConflict
	}

	if session.Model == model && session.Effort == effort {
		return session, nil
	}

	if session.ProviderSessionID != "" {
		return Session{}, ErrConflict
	}

	now := time.Now().UTC()
	if _, err := tx.ExecContext(ctx, "UPDATE sessions SET model=?, effort=?, updated_at=? WHERE id=?", model, effort, now.UnixNano(), sessionID); err != nil {
		return Session{}, err
	}

	session.Model, session.Effort, session.UpdatedAt = model, effort, now
	return session, tx.Commit()
}
