# Workspace hosts (V0.0.4 foundation)

Settings → Workspace hosts manages the built-in **Local** host and saved WSL/SSH directory profiles. Only Local supports agents, chat, terminal, team runs and workspace edits. Remote profiles are not workspace IDs, cannot be assigned to a project, and never fall back to local execution.

- Existing installations need no chat database migration. A missing host file means Local only. The separate versioned private host file contains names, distribution/host, optional SSH username, port and directory; never API keys, passwords or SSH private keys. It is saved atomically under the existing app-data lock.
- **WSL:** explicit discovery uses the Windows System32 wsl.exe helper with `--list --quiet`; no distro is started by discovery. Explicit Test path may start the chosen distro, runs one fixed `/usr/bin/test -d` command, and returns path reachability only.
- **SSH:** use an actual POSIX DNS name or IPv4, not a config alias; port defaults to 22; optional username otherwise uses the local SSH default. Test path uses the native OpenSSH client and a literal, absolute directory argument, strict existing host key validation, no trust-on-first-use, password prompts, forwarding, proxies or user config hooks/reused SSH sessions. Credentials and host keys must already be set up externally by the user. No path test runs when saving/listing profiles.
- A successful check means the endpoint reported the directory exists, not that provider authentication, writable paths, file editing, remote project membership, terminal, or model execution is supported. A failed check reports a generic action-oriented status without exposing raw stderr or remote file contents.

A later remote-runtime layer must separately implement safe session identity, provider discovery and execution, project root confinement, filesystem and write approval, transport cancellation, and explicit project-host binding before enabling remote work.
