# Clawen

A desktop workspace for AI agents on Linux and Windows.

The current development version is **0.0.4**. The three-pane workspace combines persistent conversations, a visual office driven by local runtime activity and a chat panel for installed Codex and Claude Code CLIs. Team planning, explicit task approval, scoped file review, local terminal and model options are available. Provider authentication and model access depend on the user's existing setup. WSL and SSH host profiles support explicit directory checks; remote agent execution is not implemented.

See the [desktop notes](desktop/v0.0.1/README.md) for the precise feature and release-test boundaries.

## Desktop build

The desktop uses Go, Wails and TypeScript, with GTK3/WebKit2GTK 4.1 on Linux and WebView2 on Windows.

```sh
cd desktop/v0.0.1
npm ci
./build.sh
./build/bin/clawen
```

See [desktop build notes](desktop/v0.0.1/README.md) for dependencies and QA.

Only preview runtime assets are included. Original art, editable rigs, local experiments, old deployments and build artifacts stay outside Git.

## Development workflow

- `master`: stable release branch.
- `develop`: integration branch; base all new work here.
- `feat/<short-name>`: features; `fix/<short-name>`: fixes.
- Open pull requests into `develop`. Promote tested changes from `develop` to `master` through a release pull request.

Commit messages use `#<type>(<module-type>): <short detail>`, e.g. `#feat(desktop-ui): add workspace panel` or `#fix(office-animation): repair tail alignment`.

```sh
git switch develop
git pull --ff-only origin develop
git switch -c feat/workspace-panel
# Make and test changes, then commit and push the feature branch.
git push -u origin feat/workspace-panel
```

Open a pull request targeting `develop`, not `master`.
