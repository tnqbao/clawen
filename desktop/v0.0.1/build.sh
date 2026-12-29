#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ $# -ne 0 && ( $# -ne 2 || "$1" != "--desktop" ) ]]; then
    echo "Usage: $0 [--desktop PROFILE_DIRECTORY]" >&2
    exit 2
fi

node scripts/check-release-version.mjs >/dev/null
npm run build
mkdir -p build/bin
GOTOOLCHAIN=${GOTOOLCHAIN:-go1.26.12} CGO_ENABLED=1 go build -mod=mod -trimpath -tags "desktop,production,webkit2_41" -ldflags="-s -w" -o build/bin/clawen .

if [[ $# -eq 2 ]]; then
    ./packaging/install-review.sh "$2"
fi
