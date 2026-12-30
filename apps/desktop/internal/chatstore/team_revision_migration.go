package chatstore

// Preserve the superseded plan as private audit data rather than overwriting
// it. Skipped work remains terminal and never counts as a successful result.
var migrationV10 = []string{
	`ALTER TABLE team_tasks ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0 CHECK(skipped IN (0,1))`,
	`ALTER TABLE team_tasks ADD COLUMN skip_reason TEXT NOT NULL DEFAULT ''`,
	`CREATE TABLE team_plan_revisions (
		run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
		revision INTEGER NOT NULL CHECK(revision > 0),
		goal TEXT NOT NULL,
		tasks_json TEXT NOT NULL,
		command_hash TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		PRIMARY KEY(run_id,revision)
	)`,
}
