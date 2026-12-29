package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"gauas.local/clawen/internal/teamdomain"
)

const (
	maxForkMessages = 2000
	maxForkBytes    = 64 << 20
	ForkContextMode = "visible-transcript"
)

type ForkMode string

const (
	ForkBranch    ForkMode = "branch"
	ForkDuplicate ForkMode = "duplicate"
)

var (
	ErrForkUnavailable = errors.New("only completed, inactive ordinary conversations can be copied or branched")
	ErrForkBoundary    = errors.New("select a message in a completed turn; copied history must contain only completed turns")
	ErrForkLimit       = errors.New("conversation history exceeds the local copy limit; branch from an earlier turn")
)

type ForkInput struct {
	SessionID        string `json:"sessionId"`
	ThroughMessageID string `json:"throughMessageId"`
}

// ForkSession copies the visible transcript in one immediate transaction.
// Source messages, provider continuation, team runs and tool activity remain
// untouched. Only the new conversation receives new message and turn IDs.
func (s *Store) ForkSession(ctx context.Context, input ForkInput) (Session, error) {
	if strings.TrimSpace(input.SessionID) == "" {
		return Session{}, ErrInvalid
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Session{}, err
	}
	defer tx.Rollback()

	source, err := getSession(ctx, tx, input.SessionID)
	if err != nil {
		return Session{}, err
	}

	if err := validateForkSource(ctx, tx, source); err != nil {
		return Session{}, err
	}

	mode, boundary, err := forkBoundary(ctx, tx, source.ID, input.ThroughMessageID)
	if err != nil {
		return Session{}, err
	}

	count, err := validateForkPrefix(ctx, tx, source.ID, boundary)
	if err != nil {
		return Session{}, err
	}

	history, err := readVisibleContext(ctx, tx, source.ID, boundary)
	if err != nil {
		return Session{}, err
	}

	id, err := newID()
	if err != nil {
		return Session{}, err
	}

	status := StatusCompleted
	if count == 0 {
		status = StatusIdle
	}

	now := time.Now().UTC().UnixNano()
	_, err = tx.ExecContext(ctx, `INSERT INTO sessions
		(id,agent_id,provider,working_dir,title,status,created_at,updated_at,workspace_id,personal,team_managed,model,effort)
		SELECT ?,agent_id,provider,working_dir,?,?,?,?,workspace_id,personal,0,model,effort FROM sessions WHERE id=?`,
		id, forkTitle(source.Title, mode), status, now, now, source.ID)
	if err != nil {
		return Session{}, err
	}

	if _, err := tx.ExecContext(ctx, `INSERT INTO session_forks
		(session_id,source_session_id,source_message_id,mode,context_truncated) VALUES (?,?,?,?,?)`,
		id, source.ID, input.ThroughMessageID, mode, history.Truncated); err != nil {
		return Session{}, err
	}

	if err := copyForkMessages(ctx, tx, source.ID, id, boundary, count); err != nil {
		return Session{}, err
	}

	created, err := getSession(ctx, tx, id)
	if err != nil {
		return Session{}, err
	}

	if err := tx.Commit(); err != nil {
		return Session{}, err
	}

	return created, nil
}

func validateForkSource(ctx context.Context, tx *sql.Tx, source Session) error {
	if source.HostID != "" || source.TeamManaged || source.Status != StatusCompleted || !validModelOptions(source.Model, source.Effort) {
		return ErrForkUnavailable
	}

	active, err := hasUnfinishedTeamRun(ctx, tx, source.ID)
	if err != nil {
		return err
	}
	if active {
		return ErrForkUnavailable
	}

	return nil
}

// A failed run remains unfinished until it has a durable report: failed tasks
// may be retried, blocked tasks skipped, and an in-progress report completed.
func hasUnfinishedTeamRun(ctx context.Context, db queryer, sourceID string) (bool, error) {
	var active bool
	err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM team_runs run
		LEFT JOIN sessions report ON run.report_session_id=report.id
		WHERE run.source_session_id=? AND (
			run.status NOT IN (?,?,?,?)
			OR (run.status=? AND run.report_session_id IS NULL)
			OR report.status=?))`, sourceID,
		teamdomain.Completed, teamdomain.Cancelled, teamdomain.Rejected, teamdomain.Failed, teamdomain.Failed, StatusRunning).Scan(&active)
	return active, err
}

func forkTitle(title string, mode ForkMode) string {
	title = promptTitle(title)
	if title == "" {
		title = "Conversation"
	}

	suffix := " (" + string(mode) + ")"
	prefix := []rune(title)
	limit := maxTitleRunes - len([]rune(suffix))
	if len(prefix) > limit {
		prefix = prefix[:limit]
	}
	return string(prefix) + suffix
}

// A user bubble forks before its turn; an assistant bubble includes its turn.
// Both selected messages must be from a completed, paired turn.
func forkBoundary(ctx context.Context, tx *sql.Tx, sourceID, messageID string) (ForkMode, int64, error) {
	if messageID == "" {
		var boundary int64
		err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(sequence),0) FROM messages WHERE session_id=?`, sourceID).Scan(&boundary)
		return ForkDuplicate, boundary, err
	}

	var sequence int64
	var role string
	err := tx.QueryRowContext(ctx, `SELECT selected.sequence,selected.role
		FROM messages selected JOIN messages paired ON selected.turn_id=paired.turn_id AND selected.session_id=paired.session_id
		AND selected.role!=paired.role AND paired.status=?
		WHERE selected.session_id=? AND selected.id=? AND selected.status=?`, StatusCompleted, sourceID, messageID, StatusCompleted).Scan(&sequence, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, ErrForkBoundary
	}
	if err != nil {
		return "", 0, err
	}
	if role == RoleUser {
		sequence--
	}
	return ForkBranch, sequence, nil
}

// Validate the prefix using indexed pair lookups and byte counts in SQLite.
// No transcript content enters Go memory to perform the full local copy.
func validateForkPrefix(ctx context.Context, tx *sql.Tx, id string, boundary int64) (int64, error) {
	if boundary > maxForkMessages {
		return 0, ErrForkLimit
	}

	var count, bytes, invalid int64
	err := tx.QueryRowContext(ctx, `SELECT COUNT(*),COALESCE(SUM(length(CAST(m.content AS BLOB))),0),
		COALESCE(SUM(CASE WHEN m.status!=? OR paired.id IS NULL OR paired.status!=?
			OR (m.role=? AND paired.sequence!=m.sequence+1)
			OR (m.role=? AND paired.sequence!=m.sequence-1)
			THEN 1 ELSE 0 END),0)
		FROM messages m LEFT JOIN messages paired ON m.turn_id=paired.turn_id AND m.session_id=paired.session_id
			AND m.role!=paired.role AND paired.sequence<=?
		WHERE m.session_id=? AND m.sequence<=?`, StatusCompleted, StatusCompleted, RoleUser, RoleAssistant, boundary, id, boundary).Scan(&count, &bytes, &invalid)
	if err != nil {
		return 0, err
	}
	if count > maxForkMessages || bytes > maxForkBytes {
		return 0, ErrForkLimit
	}
	if invalid != 0 || count%2 != 0 || count != boundary {
		return 0, ErrForkBoundary
	}

	return count, nil
}

// A materialized turn map guarantees one new ID per original turn. The copy
// is one SQL write regardless of transcript size; messages keep order, content,
// timestamps and model snapshots, without importing errors or tool activity.
func copyForkMessages(ctx context.Context, tx *sql.Tx, sourceID, targetID string, boundary, count int64) error {
	result, err := tx.ExecContext(ctx, `WITH turn_map AS MATERIALIZED (
		SELECT turn_id, lower(hex(randomblob(16))) AS target_turn_id FROM messages
		WHERE session_id=? AND sequence<=? AND role=?
	)
	INSERT INTO messages(id,session_id,turn_id,role,content,error,status,sequence,created_at,updated_at,model,effort)
	SELECT lower(hex(randomblob(16))),?,turn_map.target_turn_id,m.role,m.content,'',m.status,m.sequence,m.created_at,m.updated_at,m.model,m.effort
	FROM messages m JOIN turn_map ON turn_map.turn_id=m.turn_id
	WHERE m.session_id=? AND m.sequence<=? ORDER BY m.sequence`, sourceID, boundary, RoleUser, targetID, sourceID, boundary)
	if err != nil {
		return err
	}

	copied, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if copied != count {
		return ErrForkBoundary
	}

	return nil
}
