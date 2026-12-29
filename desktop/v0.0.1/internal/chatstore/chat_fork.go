package chatstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

const (
	maxForkMessages  = 2000
	maxForkBytes     = 64 << 20
	ForkContextBytes = 16 << 10
	ForkContextMode  = "visible-transcript"
)

var (
	ErrForkUnavailable = errors.New("only completed, inactive ordinary conversations can be copied or branched")
	ErrForkBoundary    = errors.New("select a message in a completed turn; copied history must contain only completed turns")
	ErrForkLimit       = errors.New("conversation history exceeds the local copy limit; branch from an earlier turn")
	ErrForkProvider    = errors.New("provider attempted to reuse another conversation")
)

type ForkInput struct {
	SessionID        string `json:"sessionId"`
	ThroughMessageID string `json:"throughMessageId"`
}

// ForkSession copies the visible transcript in one immediate transaction. Source
// messages, provider sessions, team runs, grants and tool activity stay untouched.
func (s *Store) ForkSession(ctx context.Context, input ForkInput) (Session, error) {
	if strings.TrimSpace(input.SessionID) == "" {
		return Session{}, ErrInvalid
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Session{}, err
	}
	defer tx.Rollback()

	source, err := scanSession(tx.QueryRowContext(ctx, "SELECT "+sessionColumns+sessionJoin+" WHERE sessions.id=?", input.SessionID))
	if err != nil {
		return Session{}, scanError(err)
	}

	if source.TeamManaged || source.Status != StatusCompleted || !validModelOptions(source.Model, source.Effort) {
		return Session{}, ErrForkUnavailable
	}
	var active bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM team_runs
		WHERE source_session_id=? AND status IN ('proposed','queued','running','waiting-approval','interrupted'))`, source.ID).Scan(&active)
	if err != nil {
		return Session{}, err
	}
	if active {
		return Session{}, ErrForkUnavailable
	}

	mode, boundary, err := forkBoundary(ctx, tx, source.ID, input.ThroughMessageID)
	if err != nil {
		return Session{}, err
	}

	messages, err := loadForkMessages(ctx, tx, source.ID, boundary)
	if err != nil {
		return Session{}, err
	}

	id, err := newID()
	if err != nil {
		return Session{}, err
	}
	now := time.Now().UTC()
	status := StatusCompleted
	if len(messages) == 0 {
		status = StatusIdle
	}

	title := source.Title
	if title == "" {
		title = "Conversation"
	}
	title = promptTitle(title + " (" + mode + ")")
	_, err = tx.ExecContext(ctx, `INSERT INTO sessions
		(id,agent_id,provider,working_dir,title,status,created_at,updated_at,workspace_id,personal,team_managed,model,effort)
		SELECT ?,agent_id,provider,working_dir,?,?,?, ?,workspace_id,personal,0,model,effort FROM sessions WHERE id=?`,
		id, title, status, now.UnixNano(), now.UnixNano(), source.ID)
	if err != nil {
		return Session{}, err
	}

	_, truncated := VisibleForkContext(messages)
	if _, err := tx.ExecContext(ctx, `INSERT INTO session_forks
		(session_id,source_session_id,source_message_id,mode,context_truncated) VALUES (?,?,?,?,?)`,
		id, source.ID, input.ThroughMessageID, mode, truncated); err != nil {
		return Session{}, err
	}

	if err := cloneForkMessages(ctx, tx, id, messages); err != nil {
		return Session{}, err
	}
	if err := tx.Commit(); err != nil {
		return Session{}, err
	}

	source.ID, source.Title, source.ProviderSessionID = id, title, ""
	source.Status, source.CreatedAt, source.UpdatedAt = status, now, now
	source.ForkSourceSessionID, source.ForkSourceMessageID, source.ForkMode = input.SessionID, input.ThroughMessageID, mode
	source.ForkContextMode, source.ForkContextTruncated = ForkContextMode, truncated
	return source, nil
}

// A user bubble is a before-turn boundary; assistant bubble includes its turn.
// Even a before-turn boundary must refer to a completed, paired turn.
func forkBoundary(ctx context.Context, tx *sql.Tx, sourceID, messageID string) (string, int64, error) {
	if messageID == "" {
		var boundary int64
		err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(sequence),0) FROM messages WHERE session_id=?`, sourceID).Scan(&boundary)
		return "duplicate", boundary, err
	}

	var sequence int64
	var role string
	err := tx.QueryRowContext(ctx, `SELECT selected.sequence,selected.role
		FROM messages selected JOIN messages paired ON selected.turn_id=paired.turn_id AND selected.session_id=paired.session_id
		AND selected.role!=paired.role AND paired.status='completed'
		WHERE selected.session_id=? AND selected.id=? AND selected.status='completed'`, sourceID, messageID).Scan(&sequence, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, ErrForkBoundary
	}
	if err != nil {
		return "", 0, err
	}
	if role == RoleUser {
		sequence--
	}
	return "branch", sequence, nil
}

func loadForkMessages(ctx context.Context, tx *sql.Tx, id string, boundary int64) ([]Message, error) {
	var count, bytes int64
	err := tx.QueryRowContext(ctx, `SELECT COUNT(*),COALESCE(SUM(length(CAST(content AS BLOB))),0)
		FROM messages WHERE session_id=? AND sequence<=?`, id, boundary).Scan(&count, &bytes)
	if err != nil {
		return nil, err
	}
	if count > maxForkMessages || bytes > maxForkBytes {
		return nil, ErrForkLimit
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+messageColumns+" FROM messages WHERE session_id=? AND sequence<=? ORDER BY sequence", id, boundary)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	messages := make([]Message, 0, count)
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		messages = append(messages, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(messages)%2 != 0 {
		return nil, ErrForkBoundary
	}
	for i := 0; i < len(messages); i += 2 {
		if !completePair(messages[i], messages[i+1]) {
			return nil, ErrForkBoundary
		}
	}
	return messages, nil
}

func completePair(user, assistant Message) bool {
	return user.Role == RoleUser && assistant.Role == RoleAssistant &&
		user.TurnID == assistant.TurnID && user.Sequence+1 == assistant.Sequence &&
		user.Status == StatusCompleted && assistant.Status == StatusCompleted
}

func cloneForkMessages(ctx context.Context, tx *sql.Tx, id string, messages []Message) error {
	for i := 0; i < len(messages); i += 2 {
		turnID, err := newID()
		if err != nil {
			return err
		}
		for j, m := range messages[i : i+2] {
			m.ID, err = newID()
			if err != nil {
				return err
			}
			m.SessionID, m.TurnID, m.Sequence, m.Error = id, turnID, int64(i+j+1), ""
			if err := insertMessage(ctx, tx, m); err != nil {
				return err
			}
		}
	}
	return nil
}

type visibleTurn struct {
	User      string `json:"user"`
	Assistant string `json:"assistant"`
}

// VisibleForkContext includes a contiguous suffix of complete turn pairs only;
// encoding prevents control characters from breaking the transcript structure.
// Local copies retain the full accepted transcript even when the provider
// receives only the recent bounded suffix.
func VisibleForkContext(messages []Message) (string, bool) {
	var encoded []string
	bytes := 2
	start := len(messages)
	last := len(messages)
	for last >= 2 && !completePair(messages[last-2], messages[last-1]) {
		last -= 2
	}
	for i := last - 2; i >= 0; i -= 2 {
		if !completePair(messages[i], messages[i+1]) {
			break
		}
		pair, err := json.Marshal(visibleTurn{messages[i].Content, messages[i+1].Content})
		if err != nil || len(pair)+bytes+1 > ForkContextBytes {
			break
		}
		encoded = append(encoded, string(pair))
		bytes += len(pair) + 1
		start = i
	}
	for i, j := 0, len(encoded)-1; i < j; i, j = i+1, j-1 {
		encoded[i], encoded[j] = encoded[j], encoded[i]
	}
	return "[" + strings.Join(encoded, ",") + "]", start != 0 || last != len(messages)
}

// SaveForkProviderSession cannot bind a fork to a continuation already owned
// by another local conversation. A provider emitting such an ID fails closed.
func (s *Store) SaveForkProviderSession(ctx context.Context, turnID, providerSessionID string) error {
	if strings.TrimSpace(providerSessionID) == "" {
		return ErrInvalid
	}
	result, err := s.db.ExecContext(ctx, `UPDATE sessions SET provider_session_id=?,updated_at=?
		WHERE status='running' AND id=(SELECT session_id FROM messages WHERE turn_id=? AND role='assistant' AND status='running')
		AND EXISTS (SELECT 1 FROM session_forks WHERE session_id=sessions.id)
		AND NOT EXISTS (SELECT 1 FROM sessions other WHERE other.id!=sessions.id AND other.provider=sessions.provider AND lower(other.provider_session_id)=lower(?))`,
		providerSessionID, time.Now().UTC().UnixNano(), turnID, providerSessionID)
	if err != nil {
		return err
	}
	if err := requireTransition(result); err != nil {
		return ErrForkProvider
	}
	return nil
}
