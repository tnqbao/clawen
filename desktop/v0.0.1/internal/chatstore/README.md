# Local conversation storage

`chatstore` is an independent storage layer for the V0.0.2 runtime. It uses
SQLite through the pinned pure-Go `modernc.org/sqlite` driver; no SQLite service
or C compiler is required for this package.

- One conversation is bound to an agent and provider; the conversation ID is
  separate from the provider CLI's resume/session ID.
- Each turn creates a user message and an assistant message in the same
  transaction. At most one assistant turn can be running per conversation.
  The transcript has a unique per-conversation sequence, independent of clock
  order.
- Every non-empty assistant chunk is durable once `AppendAssistant` returns.
  Callers should serialize append calls in provider output order (and may
  coalesce small chunks). Final transitions preserve partial output.
- `SaveProviderSession` stores the CLI's resume ID during the running turn.
  Late output, resume IDs, and completion events from cancelled/finished turns
  are rejected.
- `ListSessions` is one indexed query without loading each session's transcript.
  `ListMessages` reads a selected transcript in sequence order. Empty result
  sets are non-nil slices.
- On reopening after an application crash, invoke `RecoverInterrupted` **once
  after obtaining exclusive runtime ownership**. It marks previously running
  turns interrupted and preserves partial content and their resume IDs. It
  must not be run while another app instance actively owns turns.
- Store files under the current user's private app data directory, not the
  project checkout. POSIX directory/file modes are 0700/0600 when created;
  an existing database's mode is tightened. Windows uses inherited user-data
  ACLs. Conversation text is local plaintext, not encrypted. No provider
  credentials are required or intentionally stored; avoid passing credentials
  as prompts or error text. Provider API keys and login state belong to the
  provider's own credential store.

Schema version 1 is applied transactionally; opening an unsupported newer
version fails rather than downgrading the database. WAL and foreign keys are
enabled, and writes are serialized per Store while SQLite enforces database-wide
constraints.

## Tests

From the app module:

```sh
go test ./internal/chatstore
go test -race ./internal/chatstore
go test ./internal/chatstore -run '^$' -bench BenchmarkListSessions -benchmem
```

Tests exercise first-open migration, file permissions, unsupported schema,
persistence after restart, interrupted/cancelled/failed turns, stale events,
concurrent writes from two connections, context cancellation, and indexed read
plans. The benchmark lists 200 sessions with a single query.
