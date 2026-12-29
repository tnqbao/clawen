package chatstore

// Historical turns retain unknown usage. No backfill guesses from text length.
var migrationTokenUsage = []string{
	`ALTER TABLE messages ADD COLUMN token_usage TEXT NOT NULL DEFAULT '' CHECK(length(token_usage) <= 256)`,
}
