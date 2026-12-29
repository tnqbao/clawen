#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

version="$(node scripts/check-release-version.mjs)"
binary="${1:-build/bin/clawen}"
mkdir -p build
stage="$(mktemp -d "build/.deb-$version.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
export DEB_ROOT="$stage/package"

mkdir -p "$DEB_ROOT/DEBIAN" "$DEB_ROOT/usr/bin" "$DEB_ROOT/usr/share/applications"
install -m 755 "$binary" "$DEB_ROOT/usr/bin/clawen"
install -m 644 packaging/clawen.desktop "$DEB_ROOT/usr/share/applications/clawen.desktop"
install -m 644 packaging/control "$DEB_ROOT/DEBIAN/control"

python3 - <<'PY'
import os
from pathlib import Path
from PIL import Image

im = Image.open('frontend/icon.png').convert('RGBA')
for size in (16, 24, 32, 48, 64, 128, 256):
    dest = Path(os.environ['DEB_ROOT']) / f'usr/share/icons/hicolor/{size}x{size}/apps/clawen.png'
    dest.parent.mkdir(parents=True, exist_ok=True)
    im.resize((size, size), Image.Resampling.LANCZOS).save(dest, optimize=True)
    dest.chmod(0o644)
PY

find "$DEB_ROOT" -type d -exec chmod 755 {} +
package="clawen_${version}_amd64.deb"
dpkg-deb -Zgzip -z1 --root-owner-group --build "$DEB_ROOT" "$stage/$package"
mv -f -- "$stage/$package" "build/$package"
