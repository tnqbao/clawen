# Clawen

A Linux desktop workspace for AI agents.

**V0.0.1 — UI prototype only.** The three-pane workspace combines a conversation list, a simulated animated office and a chat panel. No AI provider or agent runtime is connected yet.

## Desktop build

The prototype uses Go, Wails, TypeScript, GTK3 and WebKit2GTK 4.1.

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
