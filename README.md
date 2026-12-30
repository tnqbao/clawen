# Clawen

**A multi-agent desktop workspace.**

Bring your AI agents, project conversations and terminal into one native workspace. Coordinate work with the agent you are chatting with, then see the team at work in a living 2.5D office.

[Quick start](#quick-start) · [Features](#features) · [Project structure](#project-structure) · [Documentation](#documentation)

![Clawen dark workspace with six AI agents, a visual office and a project conversation](docs/images/clawen-workspace.png)

<sub>Clawen V0.0.5 workspace preview using synthetic project data. No real provider activity is represented in this screenshot.</sub>

## Features

| Capability | What it does |
| --- | --- |
| **Conversations** | Direct messages, project chats, persistent history, streamed responses, split panes, branch and copy conversations. |
| **Agent collaboration** | Any eligible local project agent can coordinate. Auto can answer directly or delegate bounded read-only tasks by skill; Team lets you review a plan first. |
| **Visual office** | Animated cat agents, runtime-driven work states, dockable office and familiar visual cues for code, files and tools. |
| **Providers** | Discover installed Codex and Claude Code CLIs; select supported models and reasoning effort. Existing provider authentication stays with the provider. |
| **Developer workspace** | Local projects and directories, interactive terminal, scoped edit review, tool activity and provider-reported usage. |
| **Host profiles** | Local, SSH and WSL directory profiles with explicit checks. Remote agent chat is read-only and subject to host/provider requirements. |

## Development status

**V0.0.6 · Development preview**

- Native Linux and Windows builds; TypeScript build, Go tests/vet and focused browser regressions pass on the reviewed source.
- V0.0.5 baseline: native Linux regression suites and a bounded authenticated Codex Auto run (direct, planner, two sequential workers, synthesis and restart) passed. Windows native and other provider/host release gates remain open.
- V0.0.6 project-scoped history search, private user-authored/source-linked memory, explicit local Direct-chat context and bounded local context-envelope cache. See [project memory](apps/desktop/docs/project-memory.md).
- Claude Code and complete live SSH/WSL provider execution are not yet verified. Workspace writes require separate review; unrestricted Full Access is not available in this version.

The `develop` branch is the integration workspace. `master` is reserved for approved releases; do not treat a development build as a stable release.

## Quick start

Requires Go 1.26, Node.js and npm. On Linux, install the GTK3 and WebKit2GTK 4.1 development packages. On Windows, the desktop app requires Microsoft Edge WebView2.

```bash
git clone https://github.com/tnqbao/clawen.git
cd clawen
git switch develop
cd apps/desktop
npm ci
./build.sh
./build/bin/clawen
```

Linux builds produce the native executable in `apps/desktop/build/bin/`. For a Windows amd64 portable executable from a Linux build environment, run these commands from the repository root:

```bash
cd apps/desktop
npm ci
./packaging/build-windows.sh
```

The script writes the portable build and checksum under `apps/desktop/build/windows-0.0.6/`. See the [desktop build guide](apps/desktop/README.md) for packaging, isolated review profiles and runtime dependencies.

## Project structure

```text
clawen/
├── apps/
│   └── desktop/           Native Go/Wails application
│       ├── src/           TypeScript interface and localization
│       ├── internal/      Provider, runtime, persistence and team modules
│       ├── frontend/      Embedded UI and runtime presentation assets
│       ├── packaging/     Linux and Windows build scripts
│       ├── qa/            Regression fixtures
│       └── docs/          Developer documentation
└── docs/                  Project documentation assets
    ├── images/           README screenshots
    └── archive/          Historical workspace mock (not native source)
```

Applications live under `apps/`. The desktop source uses a single directory across releases; version numbers live in package metadata. Additional apps and shared packages will be added when they have real implementations.

## Documentation

- [Architecture and native build](apps/desktop/README.md)
- [Project memory and selected context](apps/desktop/docs/project-memory.md)
- [V0.0.6 memory and retrieval plan](apps/desktop/docs/v0.0.6-plan.md)
- [Project coordination](apps/desktop/docs/v005-dynamic-coordinator.md)
- [Workspace hosts](apps/desktop/docs/workspace-hosts.md)
- [Local terminal](apps/desktop/docs/local-terminal.md)
- [Provider token usage](apps/desktop/docs/provider-token-usage.md)
- [Engineering rules](AGENTS.md)

## Contributing

Create `feat/<short-name>` or `fix/<short-name>` from `develop`, keep changes reviewable, and open pull requests back to `develop`. Use the commit format `#<type>(<module-type>): <short detail>`.

```bash
cd apps/desktop
npm run build
go test ./...
go vet ./...
```

Keep original art, authoring rigs, private project data, credentials and generated build outputs out of Git. The repository includes only runtime presentation assets and approved composed screenshots.
