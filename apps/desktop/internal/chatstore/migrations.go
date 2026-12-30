package chatstore

import (
	"context"
	"database/sql"
	"fmt"
)

const schemaVersion = 16

var migrationV1 = []string{
	`CREATE TABLE sessions (
		id TEXT PRIMARY KEY NOT NULL,
		agent_id TEXT NOT NULL,
		provider TEXT NOT NULL,
		working_dir TEXT NOT NULL,
		title TEXT NOT NULL,
		provider_session_id TEXT NOT NULL DEFAULT '',
		status TEXT NOT NULL CHECK (status IN (
			'idle', 'running', 'completed', 'failed', 'cancelled', 'interrupted'
		)),
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	`CREATE INDEX sessions_agent_updated ON sessions(agent_id, updated_at DESC, id)`,
	`CREATE INDEX sessions_updated ON sessions(updated_at DESC, id)`,
	`CREATE TABLE messages (
		id TEXT PRIMARY KEY NOT NULL,
		session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
		turn_id TEXT NOT NULL,
		role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
		content TEXT NOT NULL,
		error TEXT NOT NULL DEFAULT '',
		status TEXT NOT NULL CHECK (status IN (
			'running', 'completed', 'failed', 'cancelled', 'interrupted'
		)),
		sequence INTEGER NOT NULL CHECK (sequence > 0),
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		UNIQUE (session_id, sequence),
		UNIQUE (turn_id, role)
	)`,
	`CREATE UNIQUE INDEX messages_running_session ON messages(session_id)
		WHERE role = 'assistant' AND status = 'running'`,
}

// Personal chats keep their controlled scratch folder separate from registered
// workspace metadata. Existing conversations stay attached to their old folders.
var migrationV3 = []string{
	`ALTER TABLE sessions ADD COLUMN personal INTEGER NOT NULL DEFAULT 0 CHECK (personal IN (0,1))`,
}

// Existing rows have no semantic detail or end time; never reconstruct either.
var migrationV4 = []string{
	`ALTER TABLE tool_activity ADD COLUMN action TEXT NOT NULL DEFAULT 'generic' CHECK (action IN ('generic','list-files','read-file','search-code','git-status','git-diff','git-log','test','build','terminal','edit-file','search-web','browser','app','mcp'))`,
	`ALTER TABLE tool_activity ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0`,
}

// SQLite cannot widen a column CHECK constraint in-place. Rebuild only the
// redacted activity table within the enclosing migration transaction.
var migrationV6 = []string{
	`CREATE TABLE tool_activity_v6 (
		assistant_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
		tool_id TEXT NOT NULL,
		category TEXT NOT NULL CHECK(category IN ('command','file','search','web','mcp','tool')),
		status TEXT NOT NULL CHECK(status IN ('running','completed','failed','cancelled')),
		created_at INTEGER NOT NULL,
		action TEXT NOT NULL DEFAULT 'generic' CHECK (action IN ('generic','list-files','read-file','search-code','git-status','git-diff','git-log','test','build','terminal','wait','edit-file','search-web','browser','app','mcp')),
		updated_at INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (assistant_message_id, tool_id)
	)`,
	`INSERT INTO tool_activity_v6 (assistant_message_id,tool_id,category,status,created_at,action,updated_at)
		SELECT assistant_message_id,tool_id,category,status,created_at,action,updated_at FROM tool_activity`,
	`DROP TABLE tool_activity`,
	`ALTER TABLE tool_activity_v6 RENAME TO tool_activity`,
}

// Older step rows contain lifecycle metadata only. Empty details remain
// explicitly unavailable; never infer or retrieve a historical raw log.
var migrationV7 = []string{
	`ALTER TABLE tool_activity ADD COLUMN details TEXT NOT NULL DEFAULT '' CHECK(length(details) <= 2048)`,
}

func (s *Store) migrate(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin schema migration: %w", err)
	}
	defer tx.Rollback()

	var version int
	if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return fmt.Errorf("read schema version: %w", err)
	}

	if version < 0 || version > schemaVersion {
		return fmt.Errorf("unsupported chat schema version %d (expected at most %d)", version, schemaVersion)
	}

	migrations := [][]string{migrationV1, migrationV2, migrationV3, migrationV4, migrationV5, migrationV6, migrationV7, migrationV8, migrationV9, migrationV10, migrationV11, migrationChatFork, migrationV13, migrationTokenUsage, migrationRemoteSessions, migrationProjectMemory}
	for next := version; next < schemaVersion; next++ {
		if err := applyMigration(ctx, tx, next+1, migrations[next]); err != nil {
			return err
		}
	}

	return tx.Commit()
}

func applyMigration(ctx context.Context, tx *sql.Tx, version int, statements []string) error {
	for _, statement := range statements {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate chat schema to %d: %w", version, err)
		}
	}

	if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", version)); err != nil {
		return fmt.Errorf("set schema version: %w", err)
	}

	return nil
}
