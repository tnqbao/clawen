#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
npm run build
mkdir -p build/bin
GOTOOLCHAIN=${GOTOOLCHAIN:-go1.26.12} CGO_ENABLED=1 go build -mod=mod -trimpath -tags "desktop,production,webkit2_41" -ldflags="-s -w" -o build/bin/clawen .
