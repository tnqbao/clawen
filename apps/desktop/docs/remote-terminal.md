# Remote terminal

The terminal pane defaults to Local. The remote host selector reads saved WSL
and SSH profiles without connecting. Stop a current local terminal, select the
desired remote profile, then explicitly click Start. Merely selecting a host,
opening the dock, switching chat workspaces, or restoring a layout does not
start a remote transport.

The native bridge validates the saved profile identifier and the exact scope
shown by the selector. A deleted or changed target fails closed. There is
no implicit fallback to a local shell, and no model-selected command. Windows
WSL uses an explicit distribution and Linux path; SSH uses a strict known-host
check and existing key-based authentication, with all forwarding and SSH
configuration hooks disabled. The displayed path is a remote directory,
not a local filesystem path. The shell command is fixed; subsequent terminal
input is directly user-controlled.

The UI distinguishes the local transport process from the remote shell. Read
the terminal output to establish connection success or failure. Closing the
local transport does not prove that detached remote jobs have stopped.

The tests validate argument construction, rejection of stale scopes, and
UI behavior using fixtures only. Native interactive WSL/SSH, PTY resize
propagation, and remote-job lifecycle require an explicitly authorized live
host acceptance test on the relevant platform.
