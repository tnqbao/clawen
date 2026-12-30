package chatstore

// V2 introduces persistent user identities without creating fictional agents.
// Only actual historical conversations produce legacy rows. Their session
// IDs, messages, original provider, and workspace paths are retained.
var migrationV2 = []string{
	`CREATE TABLE agents (
		id TEXT PRIMARY KEY NOT NULL,
		name TEXT NOT NULL,
		avatar TEXT NOT NULL,
		purpose TEXT NOT NULL DEFAULT '',
		persona TEXT NOT NULL DEFAULT '',
		provider TEXT NOT NULL DEFAULT '',
		permission_mode TEXT NOT NULL CHECK (permission_mode = 'read-only'),
		legacy INTEGER NOT NULL DEFAULT 0 CHECK (legacy IN (0,1)),
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	`CREATE INDEX agents_name ON agents(name COLLATE NOCASE, id)`,
	`CREATE TABLE projects (
		id TEXT PRIMARY KEY NOT NULL,
		name TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		root_dir TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	`CREATE INDEX projects_name ON projects(name COLLATE NOCASE, id)`,
	`CREATE TABLE workspaces (
		id TEXT PRIMARY KEY NOT NULL,
		project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
		name TEXT NOT NULL,
		path TEXT NOT NULL,
		legacy INTEGER NOT NULL DEFAULT 0 CHECK (legacy IN (0,1)),
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	`CREATE UNIQUE INDEX workspaces_standalone_path ON workspaces(path) WHERE project_id IS NULL`,
	`CREATE UNIQUE INDEX workspaces_project_path ON workspaces(project_id, path) WHERE project_id IS NOT NULL`,
	`CREATE INDEX workspaces_name ON workspaces(name COLLATE NOCASE, id)`,
	`CREATE INDEX workspaces_project_name ON workspaces(project_id, name COLLATE NOCASE, id)`,
	`INSERT INTO agents (id,name,avatar,purpose,provider,permission_mode,legacy,created_at,updated_at)
		SELECT agent_id,
			CASE agent_id WHEN 'black' THEN 'Minh' WHEN 'orange' THEN 'Cam'
			WHEN 'cat4' THEN 'Mướp' WHEN 'calico' THEN 'Tam thể'
			WHEN 'cat5' THEN 'Siamese' WHEN 'cat6' THEN 'Trắng'
			ELSE agent_id END,
			CASE WHEN agent_id IN ('black','orange','cat4','calico','cat5','cat6')
				THEN agent_id ELSE 'black' END,
			'', CASE WHEN provider IN ('codex','claude') THEN provider ELSE '' END,
			'read-only',1,first_created,last_updated
		FROM (
			SELECT agent_id,provider,
				MIN(created_at) OVER (PARTITION BY agent_id) AS first_created,
				MAX(updated_at) OVER (PARTITION BY agent_id) AS last_updated,
				ROW_NUMBER() OVER (PARTITION BY agent_id ORDER BY updated_at DESC,id) AS rank
			FROM sessions
		) WHERE rank = 1`,
	`INSERT INTO workspaces (id,name,path,legacy,created_at,updated_at)
		SELECT lower(hex(randomblob(16))),working_dir,working_dir,1,MIN(created_at),MAX(updated_at)
		FROM sessions WHERE working_dir <> '' GROUP BY working_dir`,
	`ALTER TABLE sessions ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE RESTRICT`,
	`CREATE INDEX sessions_workspace ON sessions(workspace_id)`,
	`UPDATE sessions SET workspace_id = (
		SELECT id FROM workspaces WHERE project_id IS NULL AND path = sessions.working_dir
	) WHERE working_dir <> ''`,
	`CREATE TABLE tool_activity (
		assistant_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
		tool_id TEXT NOT NULL,
		category TEXT NOT NULL CHECK(category IN ('command','file','search','web','mcp','tool')),
		status TEXT NOT NULL CHECK(status IN ('running','completed','failed','cancelled')),
		created_at INTEGER NOT NULL,
		PRIMARY KEY (assistant_message_id, tool_id)
	)`,
	`CREATE TRIGGER sessions_require_agent BEFORE INSERT ON sessions
		WHEN NOT EXISTS (SELECT 1 FROM agents WHERE id = NEW.agent_id)
		BEGIN SELECT RAISE(ABORT, 'unknown agent'); END`,
	`CREATE TRIGGER agents_protect_sessions BEFORE DELETE ON agents
		WHEN EXISTS (SELECT 1 FROM sessions WHERE agent_id = OLD.id)
		BEGIN SELECT RAISE(ABORT, 'agent has conversations'); END`,
}
