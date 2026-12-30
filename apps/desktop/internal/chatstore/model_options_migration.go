package chatstore

// Existing conversations retain provider defaults. Historical turns have no
// known requested model or effort; never infer these from current settings.
var migrationV11 = []string{
	`ALTER TABLE sessions ADD COLUMN model TEXT NOT NULL DEFAULT '' CHECK(length(model) <= 80)`,
	`ALTER TABLE sessions ADD COLUMN effort TEXT NOT NULL DEFAULT '' CHECK(length(effort) <= 16)`,
	`ALTER TABLE messages ADD COLUMN model TEXT NOT NULL DEFAULT '' CHECK(length(model) <= 80)`,
	`ALTER TABLE messages ADD COLUMN effort TEXT NOT NULL DEFAULT '' CHECK(length(effort) <= 16)`,
}
