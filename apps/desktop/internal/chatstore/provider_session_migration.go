package chatstore

// A non-unique index supports continuation ownership checks while allowing
// legacy databases with ambiguous historical IDs to migrate without data loss.
// Runtime refuses to resume or claim those continuations.
var migrationV13 = []string{
	`CREATE INDEX sessions_provider_resume ON sessions(provider,lower(provider_session_id)) WHERE provider_session_id!=''`,
}
