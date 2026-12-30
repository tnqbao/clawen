# Local agent CLI adapters

This module is the V0.0.2 non-interactive chat transport. It is independent of
Wails, storage, and the office view. It does not manage user logins or API keys.

## Providers

- Codex CLI: the ROG installation (0.180.0) supports JSONL execution; the
  adapter starts a read-only, non-interactive turn and resumes by UUID.
- Claude Code: current CLI v2.1.248+ supports restricted mode; use a release
  with all documented flags in the adapter. Read-only built-in tools only,
  plan mode, no Chrome or MCP tools. The adapter handles per-content-block
  assistant events and partial text deltas.

Detection checks the executable on the application's PATH each time; it does
not inspect credentials, sign in, install, update, or validate a provider's
account. On Windows the adapter discovers a native .exe or an exact known npm
package launcher under PATH; it never invokes .cmd or .bat shell wrappers.

## Provider settings

OpenRegistry loads the application's private providers.json. Each supported
provider starts enabled with PATH detection until configured. An explicit
selection persists its canonical executable path; an empty path restores
PATH. Installed and enabled are independent. Refresh lists the current local
executables without starting either CLI. Missing custom binaries stay saved,
not installed. A malformed settings file fails closed rather than silently
resetting configuration. Writes replace the private file atomically after a
successful write and sync, and failed writes do not change memory.

The Wails binding accepts a new custom path only after the user picks it
through the native file picker. The selected executable must be a regular
native binary with the supported provider name, or the exact known Codex
or Claude npm Node launcher. For npm packages the adapter finds a native
Node interpreter beside the install prefix, on PATH, or in Windows' usual
Node installation directory. It invokes that native binary with the
approved package entrypoint as an argument; no shell is involved.
A package without a usable Node interpreter is unavailable. PATH remains
the user's existing discovery mechanism. Neither validation nor refresh
invokes the provider or reads account credentials.

Prepare snapshots the resolved executable and arguments before the service
inserts a new turn. Disabling a provider rejects new conversations and
turns. Previously accepted turns keep their selected executable; conversation
history and provider-native resume IDs are unchanged.

The selected provider uses its own existing login/environment. Provider-native
session histories still belong to that CLI. Codex ignores user config and
disables optional browser/app/plugin/hook/subagent features. Claude uses
restricted mode and a minimal built-in tool allowlist. The caller should
provide a trusted project directory and accept the provider's normal network
requests and local session persistence. These controls are conservative CLI
settings, not a separate OS security boundary; managed policy, provider
behavior, and readable files remain relevant. Write-capable coding, approval
handling and external tools are out of scope here.

## Contract

Use a new Registry for the app. Providers lists supported CLIs and their
availability. Run takes one provider, prompt, explicit absolute working
directory, and optional provider-issued session UUID. The prompt goes through
stdin rather than command arguments. The caller must retain the UUID and the
same directory/provider when resuming. It must also ensure one active turn per
session and supply a cancellation context. Run delivers ordered, synchronous
session_started and text_delta events; then exactly one completed or failed
event. A failed run always returns an error; never infer success merely from
text output. Completed is emitted only after a valid terminal event and
successful CLI exit. Callbacks should not block indefinitely.

The parser suppresses tool payloads and reasoning from the transcript,
deduplicates snapshot/partial output, rejects mismatched UUIDs and incomplete
streams, and caps prompt/event/run/text sizes. Failure messages deliberately
exclude raw provider stderr and payloads, which may contain sensitive data.
If a CLI is missing or fails authentication, launch it separately in a local
terminal to check login/setup. Cancelling terminates the subprocess group on
Unix platforms and the direct child on other platforms.

## Verification

From the existing desktop module:

    go test -race ./internal/agentcli
    go vet ./internal/agentcli

Tests include subprocess fixtures, cancellation, safe argv/stdin, resume
validation, malformed and bounded output, and parser behavior. To optionally
test an already-authenticated Codex CLI in a temporary directory:

    CLAWEN_LIVE_CODEX=1 go test -run TestLiveCodexResume -count=1 ./internal/agentcli

This opt-in check makes two real model requests and may consume quota.

Protocol references:
- https://developers.openai.com/blog/eval-skills
- https://developers.openai.com/blog/codex-as-a-platform
- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/agent-sdk/streaming-output

### Model and effort selection (V0.0.4)

A blank selection adds no model/effort flag and preserves provider defaults.
Codex reads only the bounded, dedicated local model catalog when present
(user-visible, API-supported choices); this catalog is neither a live API
availability check nor a guarantee of plan entitlement. Hidden entries,
invalid names, automatic-delegation and persistent effort modes are omitted.
If the file is missing or invalid, Codex offers only its default. Claude
aliases Sonnet, Opus and Haiku are documented options with unknown local
availability; the account/CLI may resolve another version or reject them.
Source: https://code.claude.com/docs/en/cli-reference and
https://code.claude.com/docs/en/model-config. Explicit effort is a conservative
subset of documented levels; actual support can vary by model and version.

Codex 0.180.0 help exposes model/effort on exec and resume, with exec color
before the resume subcommand. All original read-only restrictions remain.
Fast mode is not enabled: this CLI exposes a service tier on initial exec
but not on resume, and the complete conversation semantics are not verified.
No model or credit-consuming call is needed to enumerate capabilities.

The runtime persists requested options (not an inferred actual provider
model) and snapshots them per turn. A selected provider session keeps its
options on resume; create a new conversation to change them. Historical
messages have blank requested values because their actual options were not
recorded. Invalid or stale explicit choices fail before provider execution;
there is no silent fallback.
