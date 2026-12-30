package chatstore

// Preserve existing manual plans; project-routed plans record the actual
// assignment and source chat independently of the private planning turn.
var migrationV9 = []string{
	`ALTER TABLE team_runs ADD COLUMN project_routed INTEGER NOT NULL DEFAULT 0 CHECK(project_routed IN (0,1))`,
	`ALTER TABLE team_runs ADD COLUMN source_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL`,
	`CREATE INDEX team_runs_source_session ON team_runs(source_session_id)`,
	`ALTER TABLE team_tasks ADD COLUMN required_skill_ids_json TEXT NOT NULL DEFAULT '[]'`,
	`ALTER TABLE team_tasks ADD COLUMN assignment_reason TEXT NOT NULL DEFAULT ''`,
	`ALTER TABLE team_tasks ADD COLUMN worker_role TEXT NOT NULL DEFAULT ''`,
}
