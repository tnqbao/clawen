#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

root="$PWD"
version="$(node -p 'require("./package.json").version')"
out="$root/build/windows-$version"
mkdir -p "$out"
npm run build

export GOTOOLCHAIN=${GOTOOLCHAIN:-go1.26.12}
# Keep target-specific Go dependency metadata in the ignored build directory.
cp go.mod "$out/go.windows.mod"
cp go.sum "$out/go.windows.sum"

resource="$root/branding_windows_amd64.syso"
test ! -e "$resource"
trap 'rm -f "$resource"' EXIT

(cd packaging/winres && GOOS=linux GOARCH=amd64 go run . "$root/frontend/icon.png" "$out/Clawen.ico" "$resource" "$version")
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -mod=mod -modfile="$out/go.windows.mod" -trimpath -tags "desktop,production" -ldflags="-s -w -H windowsgui" -o "$out/Clawen-$version-windows-amd64.exe" .

# Portable executable is the default product. NSIS is optional for installers.
if [[ "${1:-}" == "--installer" ]]; then
    cp packaging/installer.nsi "$out/installer.nsi"
    (cd "$out" && "${MAKENSIS:-makensis}" -V2 "-DAPP_VERSION=$version" installer.nsi)
fi

(cd "$out" && sha256sum *.exe > SHA256SUMS.txt)
