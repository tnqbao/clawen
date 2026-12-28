#!/usr/bin/env bash
# Install a single unprivileged desktop review app while preserving its profile.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ $# -ne 1 ]]; then
    echo "Usage: $0 PROFILE_DIRECTORY" >&2
    exit 2
fi

profile="$(realpath -m "$1")"
appdir="$HOME/.local/share/clawen-review"
applications="$HOME/.local/share/applications"
desktop="$(xdg-user-dir DESKTOP)"
test -d "$desktop"
test -x build/bin/clawen
mkdir -p "$appdir" "$applications" "$profile"/{data,config,cache}
stage="$(mktemp -d "$appdir/.install.XXXXXX")"
cleanup() {
    rm -f "$stage/clawen" "$stage/icon.png" "$stage/launch.sh" "$stage/Clawen.desktop"
    rmdir "$stage"
}
trap cleanup EXIT

install -m 755 build/bin/clawen "$stage/clawen"
install -m 644 frontend/icon.png "$stage/icon.png"
{
    printf '#!/usr/bin/env bash\n'
    printf 'export XDG_DATA_HOME=%q\n' "$profile/data"
    printf 'export XDG_CONFIG_HOME=%q\n' "$profile/config"
    printf 'export XDG_CACHE_HOME=%q\n' "$profile/cache"
    cat <<'LAUNCH'
# A desktop session supplies display variables. Also support launching from a
# noninteractive user shell when its standard Wayland socket exists.
runtime_dir="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
wayland_display="${WAYLAND_DISPLAY:-wayland-0}"
if [[ -z "${DISPLAY:-}" && -S "$runtime_dir/$wayland_display" ]]; then
    export XDG_RUNTIME_DIR="$runtime_dir" WAYLAND_DISPLAY="$wayland_display"
    export GDK_BACKEND="${GDK_BACKEND:-wayland}"
fi

LAUNCH
    printf 'exec %q "$@"\n' "$appdir/clawen"
} > "$stage/launch.sh"
chmod 755 "$stage/launch.sh"
cat > "$stage/Clawen.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Clawen
Comment=Local AI agent workspace
Exec="$appdir/launch.sh"
Icon=$appdir/icon.png
Terminal=false
Categories=Development;
StartupWMClass=Clawen
EOF
if command -v desktop-file-validate >/dev/null; then
    desktop-file-validate "$stage/Clawen.desktop"
fi

# The profile is deliberately separate from the atomically replaced binary.
mv -f "$stage/clawen" "$appdir/clawen"
mv -f "$stage/icon.png" "$appdir/icon.png"
mv -f "$stage/launch.sh" "$appdir/launch.sh"
install -m 644 "$stage/Clawen.desktop" "$applications/clawen.desktop"
install -m 755 "$stage/Clawen.desktop" "$desktop/Clawen.desktop"

# GNOME Desktop Icons may require trusted metadata in addition to executable mode.
if command -v gio >/dev/null; then
    gio set "$desktop/Clawen.desktop" metadata::trusted true 2>/dev/null || true
fi

# Remove only Clawen's known obsolete prototype launcher, not user data.
legacy="$applications/clawen-v001.desktop"
if [[ -f "$legacy" ]] && grep -qx 'Name=Clawen (v0.0.1)' "$legacy"; then
    rm -f "$legacy"
fi
if command -v update-desktop-database >/dev/null; then
    update-desktop-database "$applications"
fi
printf 'Installed %s\nDesktop: %s\nProfile: %s\n' "$appdir/clawen" "$desktop/Clawen.desktop" "$profile"
