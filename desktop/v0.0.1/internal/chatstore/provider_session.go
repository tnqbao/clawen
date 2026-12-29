package chatstore

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

var ErrProviderSessionOwned = errors.New("provider continuation is owned by another conversation or cannot be replaced")

// SaveProviderSession attaches an initial continuation or confirms the current
// one. A provider may not reuse a continuation owned by another conversation,
// including a fork, or replace an established continuation. The immediate
// transaction serializes competing provider-start events across connections.
func (s *Store) SaveProviderSession(ctx context.Context, turnID, providerSessionID string) error {
	if strings.TrimSpace(providerSessionID) == "" {
		return fmt.Errorf("%w: provider session ID required", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var sessionID, provider, current string
	err = tx.QueryRowContext(ctx, `SELECT s.id,s.provider,s.provider_session_id FROM sessions s
		JOIN messages m ON m.session_id=s.id WHERE m.turn_id=? AND m.role=? AND m.status=? AND s.status=?`,
		turnID, RoleAssistant, StatusRunning, StatusRunning).Scan(&sessionID, &provider, &current)
	switch {
	case errors.Is(scanError(err), ErrNotFound):
		return ErrConflict
	case err != nil:
		return err
	}

	if current != "" && !strings.EqualFold(current, providerSessionID) {
		return ErrProviderSessionOwned
	}

	if err := checkProviderOwnership(ctx, tx, sessionID, provider, providerSessionID); err != nil {
		return err
	}

	result, err := tx.ExecContext(ctx, `UPDATE sessions SET provider_session_id=?,updated_at=? WHERE id=? AND status=?`,
		providerSessionID, time.Now().UTC().UnixNano(), sessionID, StatusRunning)
	if err != nil {
		return err
	}
	if err := requireTransition(result); err != nil {
		return err
	}

	return tx.Commit()
}

// CheckProviderSession is called before a provider resume, preventing any
// ambiguous legacy continuation from launching. Legacy data is not deleted.
func (s *Store) CheckProviderSession(ctx context.Context, session Session) error {
	if session.ProviderSessionID == "" {
		return nil
	}
	return checkProviderOwnership(ctx, s.db, session.ID, session.Provider, session.ProviderSessionID)
}

func checkProviderOwnership(ctx context.Context, db queryer, ownerID, provider, continuation string) error {
	var claimed bool
	err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sessions
		WHERE provider=? AND provider_session_id!='' AND lower(provider_session_id)=lower(?) AND id!=?)`,
		provider, continuation, ownerID).Scan(&claimed)
	if err != nil {
		return err
	}
	if claimed {
		return ErrProviderSessionOwned
	}
	return nil
}
