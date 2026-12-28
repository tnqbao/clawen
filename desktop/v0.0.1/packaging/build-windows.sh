#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
out="$root/build/windows-branding"
mkdir -p "$out"
npm run build
export GOTOOLCHAIN=${GOTOOLCHAIN:-go1.26.12}
# Keep Go's Windows dependency additions in a separate build-only module file.
cp go.mod "$out/go.windows.mod"
cp go.sum "$out/go.windows.sum"
resource="$root/branding_windows_amd64.syso"
test ! -e "$resource"
trap 'rm -f "$resource"' EXIT
(cd packaging/winres && GOOS=linux GOARCH=amd64 go run . "$root/frontend/icon.png" "$out/Clawen.ico" "$resource")
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -mod=mod -modfile="$out/go.windows.mod" -trimpath -tags "desktop,production" -ldflags="-s -w -H windowsgui" -o "$out/Clawen-0.0.1+branding1-windows-amd64.exe" .
cp packaging/installer.nsi "$out/installer.nsi"
(cd "$out" && "${MAKENSIS:-makensis}" -V2 installer.nsi && sha256sum *.exe > SHA256SUMS.txt)
