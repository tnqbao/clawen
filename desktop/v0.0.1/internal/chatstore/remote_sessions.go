package chatstore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"gauas.local/clawen/internal/workspacehost"
)

var migrationRemoteSessions = []string{
	`CREATE TABLE remote_sessions (
  session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  host_id TEXT NOT NULL CHECK(length(host_id)=32),
  scope TEXT NOT NULL CHECK(length(scope)=64),
  resume_allowed INTEGER NOT NULL DEFAULT 1 CHECK(resume_allowed IN (0,1))
 )`,
}

var ErrRemoteResumeBlocked = errors.New("remote turn did not confirm completion; start a new conversation")

// CreateRemoteSession creates the transcript and immutable target binding in
// one transaction. No local project or workspace is inferred from remote paths.
func (s *Store) CreateRemoteSession(ctx context.Context, input SessionInput, target workspacehost.Target) (Session, error) {
	if target.Scope() == "" || target.ProfileID() == "" || input.WorkingDir != "" || input.WorkspaceID != "" || input.Model != "" || input.Effort != "" || (input.Provider != "codex" && input.Provider != "claude") {
		return Session{}, fmt.Errorf("%w: invalid remote session", ErrInvalid)
	}
	return s.createSession(ctx, input, "", false, &target, CoordinatorSource{})
}

func resolveConversationWorkspace(ctx context.Context, tx *sql.Tx, input SessionInput, personalFolder string, remote *workspacehost.Target) (Workspace, error) {
	if remote == nil {
		return conversationWorkspace(ctx, tx, input, personalFolder)
	}
	return Workspace{WorkspaceInput: WorkspaceInput{Path: remote.ProjectPath()}}, nil
}

func insertRemoteSession(ctx context.Context, tx *sql.Tx, session *Session, target workspacehost.Target) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO remote_sessions(session_id,host_id,scope) VALUES (?,?,?)`, session.ID, target.ProfileID(), target.Scope())
	if err != nil {
		return fmt.Errorf("bind remote session: %w", err)
	}
	session.HostID, session.HostScope = target.ProfileID(), target.Scope()
	return nil
}

// An accepted remote turn blocks subsequent resume until a completed result
// is durably saved. Crashes, cancellations, failed streams and disconnects
// leave the binding blocked. A local process exit is not proof of remote exit.
func reserveRemoteSession(ctx context.Context, tx *sql.Tx, sessionID string) error {
	var allowed bool
	err := tx.QueryRowContext(ctx, "SELECT resume_allowed FROM remote_sessions WHERE session_id=?", sessionID).Scan(&allowed)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return nil
	case err != nil:
		return err
	case !allowed:
		return ErrRemoteResumeBlocked
	}
	_, err = tx.ExecContext(ctx, "UPDATE remote_sessions SET resume_allowed=0 WHERE session_id=?", sessionID)
	return err
}

func completeRemoteSession(ctx context.Context, tx *sql.Tx, sessionID string) error {
	_, err := tx.ExecContext(ctx, "UPDATE remote_sessions SET resume_allowed=1 WHERE session_id=?", sessionID)
	return err
}
