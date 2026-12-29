# Native release QA (Linux / Windows)

## Linux: disposable GTK/WebKit desktop fixture

From `desktop/v0.0.1`:

```sh
GOMAXPROCS=2 GOFLAGS=-p=1 GOPROXY=off \
  CLAWEN_QA_XVFB=/path/to/Xvfb qa/native-smoke.sh
```

Requires Go 1.26.12, the existing Wails GTK3/WebKit2GTK 4.1 development
dependencies, offline npm cache, Xvfb, xauth, xwd, ffmpeg, dbus-run-session,
and Python 3. Xvfb may be an unpacked distributor package; no installation is
required when its shared libraries are present.

The script builds a **test-only** binary under `build/nativeqa/` with build tag
`nativeqa`. It runs on a private X server and D-Bus session with disposable
HOME, XDG data/config/cache/runtime, fixture workspace and CLI executables
under `/tmp/clawen-nativeqa-*`. It starts the production Wails backend and UI;
there are no real provider requests, credentials or user workspace files.
The normal build excludes the test-only startup/JS hook entirely.

Assertions:

- Detect only fixture executables; actual WebKit UI onboarding and native
  runtime are available. When supported, create and select a real roster
  agent through the native runtime.
- Real Codex JSONL adapter streams into real SQLite and updates the native
  transcript; stop persists partial response and a cancelled state.
- Failure is durable; retry is a distinct turn, provider resume passes
  the expected thread ID. When supported, normalized tool history persists
  without raw provider command, ID or output.
- Native terminal opened explicitly; real PTY receives a harmless built-in
  printf and closes. No actual user shell commands are executed.
- Native app exits, starts again on the same fixture, and restores the
  conversation, cancelled/failed/retried turns and resume identity.
- Private PNG screenshots and logs remain in the printed disposable folder.

**Picker caveat:** by default the build-tag-only QA seam authorizes exactly
one fixture directory and replaces the directory chooser result, so
headless window automation cannot accidentally select another path. It
does not replace agent, store, provider CLI, terminal or UI behavior.
To attempt the real GTK dialog with isolated XTest input, set
`CLAWEN_NATIVE_QA_REAL_PICKER=1`. This optical/keyboard automation may
time out on window-manager-less Xvfb; a manual native-picker acceptance
test is still required. Never set the nativeqa build tag for release.

## Windows: offline cross-build and static safety

```sh
GOMAXPROCS=2 GOFLAGS=-p=1 GOPROXY=off qa/check-windows.sh
```

The script builds the normal portable Windows amd64 EXE, verifies PE GUI
subsystem, version resources and SHA-256 manifest, and checks the NSIS source
for per-user install, no autostart, no automatic launch, no recursive
deletion, user-only registry writes, no bundled runtime download and
WebView2 prerequisite handling. It does not install or run software.

Additional release gates requiring a disposable Windows VM:

- Install with a non-admin account, no elevation prompt and a selected
  dedicated app directory. Confirm no automatically launched process.
- Verify WebView2 missing/present behavior, app icon, actual UI and
  CLI/PTY integration with **fixture** providers and workspace.
- Upgrade and uninstall; confirm only app files/shortcuts/registry keys
  are removed, local conversation data and other apps remain intact.
- Verify executable publisher/signature and artifact checksum as appropriate.
  Cross-build/static source inspection does not establish runtime behavior
  or a signed installer.

Neither this script nor the Linux fixture should run against a user's
active application or state directory.

### V0.0.3 native team workflow

Run the same isolated native fixture in team mode:

```sh
GOMAXPROCS=2 GOFLAGS=-p=1 GOPROXY=off \
  CLAWEN_QA_XVFB=/path/to/Xvfb qa/native-smoke.sh --team
```

The explicit fixture creates a registered project, Codex lead, Claude worker
and Codex worker; drives the native Tasks form to request and approve a
structured plan; proves that no worker session starts before approval; and
checks separate persisted worker attempts, dependency results, native team
events and Office reconciliation. The report is generated only after an
explicit UI action. A second process verifies durable state and report
restoration. Exact fixture invocation order is checked from a private log.
Both executable names resolve to a guarded local Python protocol fixture;
no external AI, credentials, or user project files are accessed.

### V0.0.4 native feature acceptance

```sh
GOMAXPROCS=2 GOFLAGS=-p=1 GOPROXY=off \
  CLAWEN_QA_XVFB=/path/to/Xvfb qa/native-smoke.sh --v004
```

Uses the actual Wails application and an isolated synthetic Codex model catalog
and CLI. It selects the model and reasoning effort in the native UI, confirms
the started-session UI and backend locks, and verifies exact provider argv.
Three source turns include an oversized historical response and a later turn.
Branching at the middle response creates a new provider identity; the fixture
asserts only the bounded recent transcript is passed, never the oversized or
later content. The original transcript remains intact. The native host bindings
exercise immutable Local and WSL/SSH profile create/edit/delete, with no
connection or discovery; an SSH sentinel fails if a probe is attempted.
A second app process verifies session and profile persistence, followed by
independent read-only SQLite and JSON assertions. No live provider, remote
host or actual WSL distro is accessed. Private screenshots and invocation
markers remain in the fixture directory.
