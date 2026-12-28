package chatstore

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

const sessionColumns = `sessions.id, agent_id, provider, working_dir, title, provider_session_id,
	sessions.status, sessions.created_at, sessions.updated_at, COALESCE(workspace_id,''), COALESCE(workspaces.project_id,'')`
const sessionJoin = ` FROM sessions LEFT JOIN workspaces ON sessions.workspace_id = workspaces.id`

func (s *Store) CreateSession(ctx context.Context, input SessionInput) (Session, error) {
	input.AgentID = strings.TrimSpace(input.AgentID)
	input.Provider = strings.TrimSpace(input.Provider)
	if input.AgentID == "" || input.Provider == "" {
		return Session{}, fmt.Errorf("%w: agent and provider required", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Session{}, err
	}
	defer tx.Rollback()

	if _, err := getAgent(ctx, tx, input.AgentID); err != nil {
		return Session{}, err
	}

	workspace, err := sessionWorkspace(ctx, tx, input)
	if err != nil {
		return Session{}, err
	}

	id, err := newID()
	if err != nil {
		return Session{}, err
	}

	now := time.Now().UTC()
	session := Session{
		ID:          id,
		AgentID:     input.AgentID,
		Provider:    input.Provider,
		WorkingDir:  workspace.Path,
		WorkspaceID: workspace.ID,
		ProjectID:   workspace.ProjectID,
		Title:       strings.TrimSpace(input.Title),
		Status:      StatusIdle,
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	_, err = tx.ExecContext(ctx, `INSERT INTO sessions (
		id, agent_id, provider, working_dir, title, status, created_at, updated_at, workspace_id
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		session.ID, session.AgentID, session.Provider, session.WorkingDir,
		session.Title, session.Status, now.UnixNano(), now.UnixNano(), session.WorkspaceID)
	if err != nil {
		return Session{}, fmt.Errorf("create session: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return Session{}, err
	}

	return session, nil
}

func sessionWorkspace(ctx context.Context, tx *sql.Tx, input SessionInput) (Workspace, error) {
	if input.WorkspaceID == "" {
		path, err := canonicalFolder(input.WorkingDir)
		if err != nil {
			return Workspace{}, err
		}

		return ensureWorkspace(ctx, tx, WorkspaceInput{Name: folderName(path), Path: path})
	}

	workspace, err := getWorkspace(ctx, tx, input.WorkspaceID)
	if err != nil {
		return Workspace{}, err
	}

	if input.WorkingDir != "" && input.WorkingDir != workspace.Path {
		return Workspace{}, fmt.Errorf("%w: workspace does not match the selected folder", ErrInvalid)
	}

	path, err := canonicalFolder(workspace.Path)
	if err != nil || path != workspace.Path {
		return Workspace{}, fmt.Errorf("%w: workspace folder no longer available", ErrInvalid)
	}

	return workspace, nil
}

func (s *Store) GetSession(ctx context.Context, id string) (Session, error) {
	row := s.db.QueryRowContext(ctx, "SELECT "+sessionColumns+sessionJoin+" WHERE sessions.id = ?", id)
	session, err := scanSession(row)
	if err != nil {
		return Session{}, fmt.Errorf("get session: %w", scanError(err))
	}

	return session, nil
}

// ListSessions returns newest updated conversations first, optionally filtered by
// one agent. It does not fetch transcripts; the selected conversation loads its
// messages in one separate query.
func (s *Store) ListSessions(ctx context.Context, agentID string) ([]Session, error) {
	query := "SELECT " + sessionColumns + sessionJoin
	var args []any
	if agentID != "" {
		query += " WHERE agent_id = ?"
		args = append(args, agentID)
	}
	query += " ORDER BY sessions.updated_at DESC, sessions.id"

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list sessions: %w", err)
	}
	defer rows.Close()

	sessions := make([]Session, 0)
	for rows.Next() {
		session, err := scanSession(rows)
		if err != nil {
			return nil, fmt.Errorf("scan session: %w", err)
		}
		sessions = append(sessions, session)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read sessions: %w", err)
	}

	return sessions, nil
}

func scanSession(row scanner) (Session, error) {
	var session Session
	var created, updated int64
	err := row.Scan(&session.ID, &session.AgentID, &session.Provider, &session.WorkingDir,
		&session.Title, &session.ProviderSessionID, &session.Status, &created, &updated, &session.WorkspaceID, &session.ProjectID)
	if err != nil {
		return Session{}, err
	}

	session.CreatedAt = timestamp(created)
	session.UpdatedAt = timestamp(updated)

	return session, nil
}

const messageColumns = `id, session_id, turn_id, role, content, error, status, sequence, created_at, updated_at`

// ListMessages returns a conversation's transcript in stable insertion order.
// An unknown or empty session returns an empty transcript.
func (s *Store) ListMessages(ctx context.Context, sessionID string) ([]Message, error) {
	rows, err := s.db.QueryContext(ctx,
		"SELECT "+messageColumns+" FROM messages WHERE session_id = ? ORDER BY sequence", sessionID)
	if err != nil {
		return nil, fmt.Errorf("list messages: %w", err)
	}
	defer rows.Close()

	messages := make([]Message, 0)
	for rows.Next() {
		message, err := scanMessage(rows)
		if err != nil {
			return nil, fmt.Errorf("scan message: %w", err)
		}
		messages = append(messages, message)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read messages: %w", err)
	}

	return messages, nil
}

func scanMessage(row scanner) (Message, error) {
	var message Message
	var created, updated int64
	err := row.Scan(&message.ID, &message.SessionID, &message.TurnID, &message.Role,
		&message.Content, &message.Error, &message.Status, &message.Sequence, &created, &updated)
	if err != nil {
		return Message{}, err
	}

	message.CreatedAt = timestamp(created)
	message.UpdatedAt = timestamp(updated)

	return message, nil
}
