#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
binary="${1:-build/bin/clawen}"
out="build/deb-branding"
mkdir -p "$out/DEBIAN" "$out/usr/bin" "$out/usr/share/applications"
install -m 755 "$binary" "$out/usr/bin/clawen"
install -m 644 packaging/clawen.desktop "$out/usr/share/applications/clawen.desktop"
sed 's/^Version: .*/Version: 0.0.1+branding1/' packaging/control > "$out/DEBIAN/control"
chmod 644 "$out/DEBIAN/control"
python3 - <<'PY'
from PIL import Image
from pathlib import Path
im=Image.open('frontend/icon.png').convert('RGBA')
for size in (16, 24, 32, 48, 64, 128, 256):
    dest=Path(f'build/deb-branding/usr/share/icons/hicolor/{size}x{size}/apps/clawen.png')
    dest.parent.mkdir(parents=True,exist_ok=True)
    im.resize((size,size),Image.Resampling.LANCZOS).save(dest,optimize=True)
    dest.chmod(0o644)
PY
find "$out" -type d -exec chmod 755 {} +
dpkg-deb -Zgzip -z1 --root-owner-group --build "$out" build/clawen_0.0.1+branding1_amd64.deb
