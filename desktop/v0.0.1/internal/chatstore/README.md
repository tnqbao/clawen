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

## Team state (schema v5)

Team runs are proposed in a registered project, then admitted only by an
explicit decision. Task dependencies are remapped from proposal keys into
durable task IDs and must form an acyclic graph. State and sanitized events
commit together; snapshots use set-based queries and a monotonic event cursor.
External command keys must be stable per invocation. A completed managed lead
session can collect its exact proposal once; changed input conflicts.

Team-managed sessions are separate, tagged durable transcripts. The runtime
must deny ordinary chat Send/Retry/Resume for these sessions. Every worker
attempt gets a fresh managed session/turn and may complete successfully only
after the matching assistant turn really completed. A preflight failure can
be recorded without fabricating a provider attempt. Recovery marks active
attempts interrupted and keeps queued work inert until explicit runtime
activation.

Reviewed edits are separate from provider permissions. A proposal is linked
to a current completed or waiting-approval attempt in the exact registered
workspace. Store decisions require exact approval scope, hash and expiry.
Consume locks cancellation while the native edit engine applies the approved
change; finalize records applied, failed, or recovery-required. A crash while
consumed must be inspected, not replayed. Unconsumed grants are revoked on
recovery. Original agent permissions remain read-only.

Approval review JSON is private native snapshot data only. Team events contain
IDs, status and timestamps, never file paths, result text or review content.
The reviewed-edit engine must validate preimages, filesystem containment and
hash itself; storage authorization does not grant unrestricted CLI writes.
