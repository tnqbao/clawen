package chatstore

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"gauas.local/clawen/internal/workspacehost"
)

const sessionColumns = `sessions.id, agent_id, provider, working_dir, title, provider_session_id,
	sessions.status, sessions.created_at, sessions.updated_at, COALESCE(workspace_id,''), COALESCE(workspaces.project_id,''), sessions.personal, sessions.team_managed, sessions.model, sessions.effort`
const sessionJoin = ` FROM sessions LEFT JOIN workspaces ON sessions.workspace_id = workspaces.id`

func (s *Store) CreateSession(ctx context.Context, input SessionInput) (Session, error) {
	return s.createSession(ctx, input, "", false, nil, CoordinatorSource{})
}

// CreatePersonalSession is used only by the runtime after it provisions an
// app-managed directory. It does not register a project or workspace.
func (s *Store) CreatePersonalSession(ctx context.Context, input SessionInput, folder string) (Session, error) {
	if input.WorkspaceID != "" || input.WorkingDir != "" || folder == "" {
		return Session{}, fmt.Errorf("%w: personal chat cannot select a workspace", ErrInvalid)
	}

	return s.createSession(ctx, input, folder, false, nil, CoordinatorSource{})
}

// CreateTeamSession reserves a separate transcript for one team operation.
// It must never be routed to ordinary user-facing Send/Retry/Resume.
func (s *Store) CreateTeamSession(ctx context.Context, input SessionInput) (Session, error) {
	if input.WorkspaceID == "" {
		return Session{}, fmt.Errorf("%w: select a registered project workspace", ErrInvalid)
	}
	return s.createSession(ctx, input, "", true, nil, CoordinatorSource{})
}

func (s *Store) createSession(ctx context.Context, input SessionInput, personalFolder string, teamManaged bool, remote *workspacehost.Target, source CoordinatorSource) (Session, error) {
	input.AgentID = strings.TrimSpace(input.AgentID)
	input.Provider = strings.TrimSpace(input.Provider)
	if !validModelOptions(input.Model, input.Effort) {
		return Session{}, fmt.Errorf("%w: invalid model or effort", ErrInvalid)
	}
	if input.AgentID == "" || input.Provider == "" {
		return Session{}, fmt.Errorf("%w: agent and provider required", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Session{}, err
	}
	defer tx.Rollback()

	agent, err := getAgent(ctx, tx, input.AgentID)
	if err != nil {
		return Session{}, err
	}
	if teamManaged {
		if err := validateTeamSessionProvider(ctx, tx, agent, input, source); err != nil {
			return Session{}, err
		}
	}

	workspace, err := resolveConversationWorkspace(ctx, tx, input, personalFolder, remote)
	if err != nil {
		return Session{}, err
	}

	if teamManaged && (workspace.ProjectID == "" || workspace.Legacy) {
		return Session{}, fmt.Errorf("%w: team session requires a registered project", ErrInvalid)
	}

	id, err := newID()
	if err != nil {
		return Session{}, err
	}

	now := time.Now().UTC()
	session := Session{
		ID:       id,
		AgentID:  input.AgentID,
		Provider: input.Provider,
		Model:    input.Model, Effort: input.Effort,
		WorkingDir:  workspace.Path,
		WorkspaceID: workspace.ID,
		ProjectID:   workspace.ProjectID,
		Personal:    personalFolder != "",
		TeamManaged: teamManaged,
		Title:       strings.TrimSpace(input.Title),
		Status:      StatusIdle,
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	var workspaceID any
	if workspace.ID != "" {
		workspaceID = workspace.ID
	}

	_, err = tx.ExecContext(ctx, `INSERT INTO sessions (
		id, agent_id, provider, working_dir, title, status, created_at, updated_at, workspace_id, personal, team_managed, model, effort
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		session.ID, session.AgentID, session.Provider, session.WorkingDir,
		session.Title, session.Status, now.UnixNano(), now.UnixNano(), workspaceID, session.Personal, session.TeamManaged, session.Model, session.Effort)
	if err != nil {
		return Session{}, fmt.Errorf("create session: %w", err)
	}

	if remote != nil {
		if err := insertRemoteSession(ctx, tx, &session, *remote); err != nil {
			return Session{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return Session{}, err
	}

	return session, nil
}

func conversationWorkspace(ctx context.Context, tx *sql.Tx, input SessionInput, personalFolder string) (Workspace, error) {
	if personalFolder == "" {
		return sessionWorkspace(ctx, tx, input)
	}

	path, err := canonicalFolder(personalFolder)
	if err != nil || path != personalFolder {
		return Workspace{}, fmt.Errorf("%w: personal chat folder unavailable", ErrInvalid)
	}

	return Workspace{WorkspaceInput: WorkspaceInput{Path: path}}, nil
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

const forkReadColumns = sessionColumns + `,COALESCE(session_forks.source_session_id,''),COALESCE(session_forks.source_message_id,''),COALESCE(session_forks.mode,''),COALESCE(session_forks.context_truncated,0),COALESCE(remote_sessions.host_id,''),COALESCE(remote_sessions.scope,''),COALESCE(NOT remote_sessions.resume_allowed,0),
	NOT sessions.team_managed AND EXISTS(SELECT 1 FROM team_runs WHERE team_runs.source_session_id=sessions.id)`
const forkReadJoin = sessionJoin + ` LEFT JOIN session_forks ON sessions.id=session_forks.session_id LEFT JOIN remote_sessions ON sessions.id=remote_sessions.session_id`

func (s *Store) GetSession(ctx context.Context, id string) (Session, error) {
	session, err := getSession(ctx, s.db, id)
	if err != nil {
		return Session{}, fmt.Errorf("get session: %w", err)
	}

	return session, nil
}

// ListSessions returns newest updated conversations first, optionally filtered by
// one agent. It does not fetch transcripts; the selected conversation loads its
// messages in one separate query. Team source membership is an indexed
// EXISTS projection of durable runs, not a separate query per session.
func (s *Store) ListSessions(ctx context.Context, agentID string) ([]Session, error) {
	query := "SELECT " + forkReadColumns + forkReadJoin
	var args []any
	if agentID != "" {
		query += " WHERE agent_id = ?"
		args = append(args, agentID)
	}
	query += " ORDER BY sessions.updated_at DESC, sessions.id"

	sessions, err := queryList(ctx, s.db, query, scanSession, args...)
	if err != nil {
		return nil, fmt.Errorf("list sessions: %w", err)
	}
	return sessions, nil
}

func getSession(ctx context.Context, db queryer, id string) (Session, error) {
	session, err := scanSession(db.QueryRowContext(ctx, "SELECT "+forkReadColumns+forkReadJoin+" WHERE sessions.id=?", id))
	if err != nil {
		return Session{}, scanError(err)
	}
	return session, nil
}

func scanSession(row scanner) (Session, error) {
	var session Session
	var created, updated int64
	err := row.Scan(&session.ID, &session.AgentID, &session.Provider, &session.WorkingDir,
		&session.Title, &session.ProviderSessionID, &session.Status, &created, &updated, &session.WorkspaceID, &session.ProjectID, &session.Personal, &session.TeamManaged, &session.Model, &session.Effort,
		&session.ForkSourceSessionID, &session.ForkSourceMessageID, &session.ForkMode, &session.ForkContextTruncated, &session.HostID, &session.HostScope, &session.RemoteResumeBlocked, &session.TeamSource)
	if err != nil {
		return Session{}, err
	}
	if session.ForkMode != "" {
		session.ForkContextMode = ForkContextMode
	}
	session.CreatedAt = timestamp(created)
	session.UpdatedAt = timestamp(updated)
	return session, nil
}

const messageColumns = `id, session_id, turn_id, role, content, error, status, sequence, created_at, updated_at, model, effort`

// ListMessages returns a conversation's transcript in stable insertion order.
// An unknown or empty session returns an empty transcript.
func (s *Store) ListMessages(ctx context.Context, sessionID string) ([]Message, error) {
	rows, err := s.db.QueryContext(ctx,
		"SELECT "+messageColumns+", token_usage FROM messages WHERE session_id = ? ORDER BY sequence", sessionID)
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
	var encodedUsage string
	err := row.Scan(&message.ID, &message.SessionID, &message.TurnID, &message.Role,
		&message.Content, &message.Error, &message.Status, &message.Sequence, &created, &updated, &message.Model, &message.Effort, &encodedUsage)
	if err != nil {
		return Message{}, err
	}

	if message.Role == RoleAssistant && message.Status == StatusCompleted {
		message.TokenUsage = decodeTokenUsage(encodedUsage)
	}

	message.CreatedAt = timestamp(created)
	message.UpdatedAt = timestamp(updated)

	return message, nil
}
