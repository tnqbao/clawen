# Local interactive terminal (V0.0.2)

The terminal is separate from AI runs. It opens a real local PTY only after a user
selects a workspace directory and clicks **Mở terminal**. Typed input stays
between the desktop webview and the shell process: no network service, AI
commands, environment changes, persistent terminal transcript, or credential
storage are introduced.

## Integration

The desktop runtime owns one `terminal.Manager` instantiated with an event
callback. Emit its events through the Wails topic `clawen:terminal`, and call
`Shutdown()` when the desktop runtime ends.

Expose the following methods on the native `main.Runtime` binding:

| Method | Result |
| --- | --- |
| `PickWorkspace()` | Selected absolute directory, or empty on cancellation |
| `OpenTerminal(cwd, cols, rows)` | `{id, cwd, shell}` |
| `WriteTerminal(id, data)` | Queues user keyboard/paste input |
| `ResizeTerminal(id, cols, rows)` | Resizes the PTY |
| `CloseTerminal(id)` | Stops and cleans up the terminal |

The bridge should accept an explicitly user-selected directory. It must not
call these methods automatically in response to model instructions. The
standalone `frontend/terminal.html` view can be embedded in a same-origin
native iframe. In a static browser preview, all terminal controls are disabled.
Remove the view or close its terminal explicitly when no longer needed.

Output events contain `{id, kind:"output", data}` with raw bytes encoded using
standard base64, preserving Unicode even when byte sequences span chunks. Exit
events contain `{id, kind:"exit", exitCode}`. A listener may receive output
before the OpenTerminal promise resolves, so the view buffers only a bounded
startup queue. Do not persist or log event data.

## Build and test

From the desktop module:

```sh
npm ci
npm run build
GOMAXPROCS=2 go test -p 1 -race ./internal/terminal
python3 qa/terminal_ui_test.py
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go test -c -o /tmp/clawen-terminal-win.test.exe ./internal/terminal
```

The build uses pinned xterm.js 6.0.0 and fit addon 0.11.0 assets from
`node_modules`, copied into the local embedded frontend with their MIT licenses.
No CDN or external runtime fetch is used. Run the frontend build before building
the Go desktop binary.

On Linux the service starts Bash (without user's startup scripts) or POSIX sh.
Windows prefers an installed Git Bash (providing GNU commands such as
`ls -l`), then PowerShell (standard installation or an absolute executable
on PATH), Windows PowerShell, and Command Prompt with AutoRun disabled.
Bash and PowerShell start without profile scripts. All use Windows ConPTY
(via go-pty v0.2.3). The shell name is reported by the native session. ANSI
colors are rendered using the selected xterm theme; shell-specific commands
remain native (`ls` in PowerShell, `dir` in Command Prompt). Native Linux PTY tests verify input, output, UTF-8, resize,
exit, cancellation, background session job cleanup, bounded sessions and
concurrent shutdown. The Windows target is cross-compiled; a native Windows
ConPTY run is still required before claiming Windows runtime validation.

This is a local user shell, not a security sandbox. It has the user's normal
local account permissions. A process explicitly detached into a different OS
session is outside terminal ownership; do not treat PTY cleanup as a sandbox.
