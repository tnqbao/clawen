#!/usr/bin/env bash
# Run after npm run build and a nativeqa-tagged build. Uses private fixture-only Xvfb.
# --shortcut verifies physical Ctrl+W with the app composer, modal, and native PTY.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
xvfb="${CLAWEN_QA_XVFB:?Set local Xvfb path}"
binary="${CLAWEN_QA_BINARY:-$PWD/build/nativeqa/clawen}"
mode=terminal-input
keys=(ascii printf nbsp paste-enter)
if [[ "${1:-}" == "--shortcut" ]]; then
    mode=shortcut
    keys=(shortcut-close shortcut-modal shortcut-terminal)
fi
test -x "$binary"
fixture=$(mktemp -d /tmp/clawen-nativeqa-XXXXXX)
mkdir -p "$fixture"/{bin,home,workspace,data,config,cache,runtime,proof}
chmod 700 "$fixture/runtime"
install -m 700 qa/fixture-codex.sh "$fixture/bin/codex"
install -m 700 qa/fixture-claude.sh "$fixture/bin/claude"
touch "$fixture/workspace/.clawen-native-qa"
printf 'QA fixture: %s\n' "$fixture"
display=
for number in $(seq 203 299); do
    if [[ ! -e "/tmp/.X$number-lock" && ! -e "/tmp/.X11-unix/X$number" ]]; then
        display=":$number"; break
    fi
done
test -n "$display"
export DISPLAY="$display" XAUTHORITY="$fixture/xauth"
touch "$XAUTHORITY"
xauth -f "$XAUTHORITY" add "$DISPLAY" . "$(openssl rand -hex 16)"
"$xvfb" "$DISPLAY" -screen 0 1440x900x24 -nolisten tcp -auth "$XAUTHORITY" >"$fixture/proof/xvfb.log" 2>&1 &
xserver=$!
app=
cleanup() {
    if [[ -n "$app" ]]; then kill -- "-$app" 2>/dev/null || true; wait "$app" 2>/dev/null || true; fi
    kill "$xserver" 2>/dev/null || true; wait "$xserver" 2>/dev/null || true
}
trap cleanup EXIT
for attempt in $(seq 1 50); do xdpyinfo >/dev/null 2>&1 && break; sleep .1; done
xdpyinfo >/dev/null
log="$fixture/proof/$mode.log"
setsid env -i HOME="$fixture/home" PATH="$fixture/bin:/usr/bin:/bin" LANG=C.UTF-8 TERM=xterm-256color \
    DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" XDG_DATA_HOME="$fixture/data" XDG_CONFIG_HOME="$fixture/config" \
    XDG_CACHE_HOME="$fixture/cache" XDG_RUNTIME_DIR="$fixture/runtime" GDK_BACKEND=x11 GIO_USE_VFS=local \
    CLAWEN_NATIVE_QA_ROOT="$fixture" CLAWEN_NATIVE_QA_PHASE="$mode" \
    /usr/bin/dbus-run-session -- "$binary" >"$log" 2>&1 &
app=$!
for phase in "${keys[@]}"; do
    for attempt in $(seq 1 200); do
        grep -q "CLAWEN_NATIVE_QA KEYS $phase$" "$log" && break
        if grep -q 'CLAWEN_NATIVE_QA FAIL' "$log" || ! kill -0 "$app" 2>/dev/null; then cat "$log"; exit 1; fi
        sleep .1
    done
    grep -q "CLAWEN_NATIVE_QA KEYS $phase$" "$log"
    python3 qa/native-terminal-keys.py "$phase"
done
for attempt in $(seq 1 200); do
    grep -Eq 'CLAWEN_NATIVE_QA (PASS|FAIL)' "$log" && break
    sleep .1
done
cat "$log"
grep -q "CLAWEN_NATIVE_QA PASS $mode" "$log"
! grep -q 'CLAWEN_NATIVE_QA FAIL' "$log"
printf 'Private evidence: %s\n' "$log"
