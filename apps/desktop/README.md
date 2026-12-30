# Clawen 0.0.6 — agent workspace

Clawen connects installed agent CLIs to a Wails desktop chat and 2.5D office.
The Go/TypeScript source lives in `apps/desktop/`; release versions live in package
metadata rather than duplicate source trees.

## Features

- Six persistent visual agent identities; separate conversation IDs, native
  provider resume IDs, workspaces, ordered user/assistant messages and drafts.
- Codex and Claude Code adapters using installed executables and their existing
  authentication. CLI availability does not imply authentication. Manage enabled
  providers, automatic PATH discovery and manually picked executable paths via
  the bottom-left Settings icon. No API keys are copied or stored by Clawen.
- Explicit directory selection, real streamed assistant output, local SQLite
  history, cancellation and interrupted-run recovery. Office cats visualize
  running conversations rather than simulated workload when the runtime is connected.
- User-initiated interactive local terminal (Linux PTY, Windows ConPTY). Open
  the terminal panel, choose a directory and click **Mở terminal**. The shell
  runs only what you type; agent chat does not control it.
- Chat-first workspace with up to three independent chat panes, grouped
  conversations and optional office view. Head-only static chat avatars and
  original animated mascots only during actual startup or skippable first-run
  onboarding; V4 office, HiDPI rendering and 50 clips remain intact.
- V0.0.4: per-conversation requested model and supported reasoning effort,
  saved with each turn. Once the provider session starts, open a new chat to
  change these options. Catalog entries are not evidence of account access.
- Duplicate or branch completed local conversations; the new conversation
  starts without a shared provider resume ID and uses bounded inherited
  context on its first turn. Team-managed sessions cannot be forked.
- Workspace host profiles for Local, WSL and SSH, with explicit path checks.
  V0.0.5 adds host-bound read-only remote chat and explicit remote terminal; see [workspace hosts](docs/workspace-hosts.md).
- Any eligible local project agent can coordinate its own chat. Auto is the
  default for eligible local project chats and can answer directly or dispatch
  bounded read-only tasks; Team reviews a plan before dispatch. See
  [dynamic coordinator](docs/v005-dynamic-coordinator.md).
- V0.0.6: [project memory and selected context](docs/project-memory.md), with manual search, durable private notes, explicit Direct context, and local envelope-cache counters.
- Completed turns show provider-reported token and cache counts when available;
  this is telemetry, not an app-level prompt cache. See
  [usage](docs/provider-token-usage.md).

The chat runtime uses conservative read-only/plan provider modes. It does not
grant arbitrary agent writes, bypass approvals, install or authenticate CLI
tools, or provision remote worktrees. Team proposals, approval, isolated
read-only provider attempts, durable status and reports remain available.
Reviewed scoped edits to existing files require explicit approval and apply
on supported Linux and Windows filesystems only. See
[provider notes](internal/agentcli/README.md) and [terminal notes](docs/local-terminal.md).

## Build and run

Linux: Go 1.26, Node.js/npm, GTK3 and WebKit2GTK 4.1 development packages.

```sh
npm ci
./build.sh
./build/bin/clawen
```

For iterative Linux review, use `./build.sh --desktop /path/to/review-profile`.
This replaces the same user-local executable and Desktop/application-menu
shortcut on every successful build (no sudo). Reuse the same profile path to
retain chats and settings. For an isolated trial on either OS, launch the binary with `--review-profile /absolute/path` (Windows uses an absolute native path); the app keeps its separate database there. Close the review app before replacing it, then launch
Clawen from the Desktop. The source-only build remains available for CI and
packaging.

Debian package (optional; resource conversion also requires Pillow):
`./packaging/build-deb.sh`.

Windows amd64 portable cross-build from Linux: `./packaging/build-windows.sh`.
This emits the executable and SHA256SUMS in `build/windows-0.0.6/`; Windows must
have the Edge WebView2 runtime. The optional `--installer` flag additionally
builds the NSIS setup executable if NSIS is available.

The build bundles the pinned xterm.js assets locally before Go embeds the
frontend; no CDN is required. Static browser preview clearly indicates that
there is no native agent runtime or interactive shell.

## Local data and safety

Chat history and provider resume IDs are stored in a private SQLite database in
the user's data directory (Linux: `$XDG_DATA_HOME/clawen` or
`~/.local/share/clawen`; Windows: local app data `clawen`). The runtime holds a
cross-process directory lock to prevent concurrent recovery, marks unfinished
turns interrupted on startup and cancels live runs before clean shutdown.
Provider enablement and selected executable paths are kept in local
`providers.json` within the same private data directory.

The runtime permits at most six concurrent chat turns (one per conversation),
a 64 KiB prompt, 4 MiB assistant response and one hour per run. Terminal IO is
transient and is not stored in chat history. The native terminal has the local
user's privileges; read-only agent modes are not a general-purpose security
sandbox. Review the chosen workspace and the provider's own permissions.

## Tests

```sh
npm ci
npm run build
go test -tags 'desktop,production,webkit2_41' ./...
go test -race ./internal/...
python3 qa/ui_test.py
python3 qa/runtime_chat_test.py
python3 qa/workspace_ux_test.py
python3 qa/provider_settings_test.py
python3 qa/terminal_ui_test.py
python3 qa/terminal_dialog_test.py
python3 qa/office_v4_test.py
python3 qa/hidpi_test.py
```

The Go integration test uses a local fake executable with the actual provider
parser and SQLite; it does not require an account or network. Browser tests use
a mock Wails binding where appropriate. The opt-in installed-provider test
requires existing authentication and may consume provider quota; it is not
part of the default suite.
