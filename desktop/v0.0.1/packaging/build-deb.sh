#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

version="$(node -p 'require("./package.json").version')"
binary="${1:-build/bin/clawen}"
export DEB_ROOT="build/deb-$version"
test "$(awk '/^Version:/ {print $2}' packaging/control)" = "$version"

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
dpkg-deb -Zgzip -z1 --root-owner-group --build "$DEB_ROOT" "build/clawen_${version}_amd64.deb"
