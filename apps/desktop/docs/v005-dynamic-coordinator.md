# V0.0.5 session-scoped coordinator

Any eligible agent in a registered project may coordinate its own chat.
The existing `leadAgentId` and related stored field names are retained for
compatibility; they identify the coordinator for a single run, not a global
leader role. The previous `lead` role identifier remains a Planning capability
profile for existing configurations.

## Contract

- `RequestProjectPlan` requires the actual ordinary `sourceSessionId`, with
  matching agent and workspace. A personal chat, team-owned transcript, wrong
  workspace, or unregistered coordinator is rejected.
- The app resolves teammates from project membership in one roster query. Roles
  do not determine authority. Assignments must match an enabled skill and are
  revalidated before persistence, approval and launch. The coordinator cannot
  choose itself. Planning inherits the source provider/model/effort in a fresh
  isolated execution transcript, not the source provider session ID.
- Default: create a proposal for explicit review. `autoDispatchReadOnly: true`
  is an explicit user choice for this request only, authorizing a bounded
  validated read-only plan; model outputs cannot grant that choice.
- The JSON plan stays version 2. Auto mode may return an explicit empty
  `tasks: []`; `CollectTeamPlan` then returns `status: "completed"` with
  `noDelegation: true`, no team run and no worker launch. Default review mode
  still requires 1–6 tasks.
- Auto dispatch records `team-proposed` and `team-auto-approved` in the same
  SQLite transaction as queued tasks. It is distinguishable from manual
  `team-approved`. Duplicate collection does not create another run.
- A pending request cancelled before collection never dispatches workers,
  even if the planner process completed just before cancellation. The
  separate planner transcript retains its real execution status.
- Existing limits remain in effect: one delegation layer, at most six tasks,
  acyclic dependencies, two concurrent workers and per-worker exclusion.
  Ordinary direct messages do not launch a team plan.
- Worker attempts remain read-only. Reviewed edits still require separate
  approvals; no external action or new permission is granted by auto dispatch.
  The linked report remains an explicit read-only user action, using the
  planning transcript's provider/model/effort. Run and report history is
  scoped to the originating chat.

## Verification

Windows Go fixture tests use an isolated ordinary test directory, no live
providers, and no user project data. The dynamic tests cover two independently
coordinating roles, source-session mismatch, nested delegation rejection, one
auto approval event, default review, one worker run per task, source-scoped
history, explicit no-delegation, cancel-after-planner-before-collect, invalid
empty documents and unchanged direct chat.

`go test -count=1 ./internal/chatstore ./internal/teamruntime`
