package chatstore

// Forks retain local provenance without sharing the provider continuation.
var migrationChatFork = []string{
	`CREATE TABLE session_forks (
		session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
		source_session_id TEXT NOT NULL,
		source_message_id TEXT NOT NULL DEFAULT '',
		mode TEXT NOT NULL CHECK(mode IN ('branch','duplicate')),
		context_truncated INTEGER NOT NULL CHECK(context_truncated IN (0,1))
	)`,
}
