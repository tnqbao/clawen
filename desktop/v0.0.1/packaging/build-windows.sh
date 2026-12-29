#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ $# -ne 0 && ( $# -ne 1 || "$1" != "--installer" ) ]]; then
    echo "Usage: $0 [--installer]" >&2
    exit 2
fi

root="$PWD"
version="$(node scripts/check-release-version.mjs)"
out="$root/build/windows-$version"
mkdir -p "$root/build"
stage="$(mktemp -d "$root/build/.windows-$version.XXXXXX")"
resource="$root/branding_windows_amd64.syso"
if [[ -e "$resource" ]]; then
    rmdir "$stage"
    echo "Existing Windows resource file; another build may be running" >&2
    exit 1
fi

backup=
cleanup() {
    rm -f -- "$resource"
    rm -rf -- "$stage"
    if [[ -n "$backup" && ! -e "$out" ]]; then
        mv -- "$backup" "$out"
    fi
}
trap cleanup EXIT

npm run build
export GOTOOLCHAIN=${GOTOOLCHAIN:-go1.26.12}
# Keep target-specific Go dependency metadata in the ignored build directory.
cp go.mod "$stage/go.windows.mod"
cp go.sum "$stage/go.windows.sum"

portable="Clawen-$version-windows-amd64.exe"
installer="Clawen-Setup-$version-windows-amd64.exe"
(cd packaging/winres && go run . "$root/frontend/icon.png" "$stage/Clawen.ico" "$resource" "$version")
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -mod=mod -modfile="$stage/go.windows.mod" -trimpath -tags "desktop,production" -ldflags="-s -w -H windowsgui" -o "$stage/$portable" .

artifacts=("$portable")
if [[ "${1:-}" == "--installer" ]]; then
    cp packaging/installer.nsi packaging/webview2-preflight.nsh "$stage/"
    (cd "$stage" && "${MAKENSIS:-makensis}" -V2 "-DAPP_VERSION=$version" installer.nsi)
    artifacts+=("$installer")
fi

(cd "$stage" && sha256sum "${artifacts[@]}" > SHA256SUMS.txt && sha256sum -c SHA256SUMS.txt)

# Publish only the complete current build. Retain the previous directory
# separately because it may contain an installer or inspection evidence.
if [[ -e "$out" ]]; then
    backup="$(mktemp -d "$root/build/windows-$version.previous.XXXXXX")"
    rmdir "$backup"
    mv -- "$out" "$backup"
fi
mv -- "$stage" "$out"
if [[ -n "$backup" ]]; then
    printf 'Previous build preserved: %s\n' "$backup"
fi
printf 'Windows build: %s\n' "$out"
