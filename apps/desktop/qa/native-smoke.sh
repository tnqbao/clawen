#!/usr/bin/env bash
# Runs only against disposable fixture paths and a private X11 display.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077

xvfb="${CLAWEN_QA_XVFB:-$(command -v Xvfb || true)}"
test -x "$xvfb" || { echo "Set CLAWEN_QA_XVFB to a local Xvfb executable"; exit 1; }
for program in xauth xdpyinfo xwininfo xwd ffmpeg dbus-run-session python3; do
    command -v "$program" >/dev/null || { echo "Missing QA tool: $program"; exit 1; }
done

npm ci --offline --no-audit --no-fund
npm run build
mkdir -p build/nativeqa
GOTOOLCHAIN="${GOTOOLCHAIN:-go1.26.12}" CGO_ENABLED=1 go build -trimpath -tags "desktop,production,webkit2_41,nativeqa" -ldflags="-s -w" -o build/nativeqa/clawen .
binary="$PWD/build/nativeqa/clawen"

fixture=$(mktemp -d /tmp/clawen-nativeqa-XXXXXX)
mkdir -p "$fixture"/{bin,home,workspace,data,config,cache,runtime,proof}
chmod 700 "$fixture/runtime"
if [[ "${1:-}" == "--v004" ]]; then
    install -m 700 qa/fixture-v004-provider.py "$fixture/bin/codex"
    install -m 700 qa/fixture-claude.sh "$fixture/bin/claude"
    mkdir -p "$fixture/home/.codex"
    printf '%s\n' '{"models":[{"slug":"fixture-model","display_name":"Fixture model","visibility":"list","supported_in_api":true,"default_reasoning_level":"medium","supported_reasoning_levels":[{"effort":"medium"},{"effort":"high"}]}]}' >"$fixture/home/.codex/models_cache.json"
    # Test paths are deliberately never invoked. Sentinel fails if they are.
    printf '#!/bin/sh\n: > "$HOME/../workspace/unexpected-host-probe"\nexit 97\n' >"$fixture/bin/ssh"
    chmod 700 "$fixture/bin/ssh"
elif [[ "${1:-}" == "--team" ]]; then
    install -m 700 qa/fixture-team-provider.py "$fixture/bin/codex"
    install -m 700 qa/fixture-team-provider.py "$fixture/bin/claude"
else
    install -m 700 qa/fixture-codex.sh "$fixture/bin/codex"
    install -m 700 qa/fixture-claude.sh "$fixture/bin/claude"
fi
touch "$fixture/workspace/.clawen-native-qa"
printf 'QA fixture: %s\n' "$fixture"

display=
for number in $(seq 103 199); do
    if [[ ! -e "/tmp/.X$number-lock" && ! -e "/tmp/.X11-unix/X$number" ]]; then
        display=":$number"; break
    fi
done
test -n "$display"
export DISPLAY="$display" XAUTHORITY="$fixture/xauth"
touch "$XAUTHORITY"
xauth -f "$XAUTHORITY" add "$DISPLAY" . "$(openssl rand -hex 16)"
"$xvfb" "$DISPLAY" -screen 0 1600x1000x24 -nolisten tcp -auth "$XAUTHORITY" >"$fixture/proof/xvfb.log" 2>&1 &
xserver=$!
app=
cleanup() {
    if [[ -n "$app" ]]; then kill -- "-$app" 2>/dev/null || true; wait "$app" 2>/dev/null || true; fi
    kill "$xserver" 2>/dev/null || true
    wait "$xserver" 2>/dev/null || true
}
trap cleanup EXIT
for attempt in $(seq 1 50); do
    xdpyinfo >/dev/null 2>&1 && break
    sleep .1
done
xdpyinfo >/dev/null

run_phase() {
    local phase="$1" log="$fixture/proof/$1.log" handled=0
    local screenshot
    setsid env -i HOME="$fixture/home" PATH="$fixture/bin:/usr/bin:/bin" \
        LANG=C.UTF-8 TERM=xterm-256color GOMAXPROCS="${GOMAXPROCS:-2}" DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" \
        XDG_DATA_HOME="$fixture/data" XDG_CONFIG_HOME="$fixture/config" \
        XDG_CACHE_HOME="$fixture/cache" XDG_RUNTIME_DIR="$fixture/runtime" \
        GDK_BACKEND=x11 GIO_USE_VFS=local CLAWEN_NATIVE_QA_ROOT="$fixture" CLAWEN_NATIVE_QA_PHASE="$phase" \
        CLAWEN_NATIVE_QA_REAL_PICKER="${CLAWEN_NATIVE_QA_REAL_PICKER:-0}" \
        /usr/bin/dbus-run-session -- "$binary" >"$log" 2>&1 &
    app=$!

    for attempt in $(seq 1 600); do
        if [[ -f "$log" ]]; then
            local picks
            picks=$(grep -c 'CLAWEN_NATIVE_QA PICK' "$log" || true)
            if (( picks > handled )); then
                python3 qa/native-picker.py "$fixture/workspace"
                handled=$picks
            fi

            for screenshot in onboarding sidebar-before-send streamed office-detached office terminal terminal-closed restart team-preview team-complete team-report team-restored v004-model v004-branch v004-hosts v004-restored; do
                if grep -q "CLAWEN_NATIVE_QA SCREEN $screenshot$" "$log" && [[ ! -f "$fixture/proof/$screenshot.png" ]]; then
                    if [[ "$screenshot" == office-detached ]]; then
                        xwininfo -root -tree | grep -F 'Clawen — Office' >"$fixture/proof/office-window.txt"
                    fi
                    xwd -root -silent -out "$fixture/proof/$screenshot.xwd"
                    ffmpeg -v error -y -i "$fixture/proof/$screenshot.xwd" -frames:v 1 -threads 1 "$fixture/proof/$screenshot.png"
                fi
            done

            if grep -q 'CLAWEN_NATIVE_QA FAIL' "$log"; then break; fi
            if ! kill -0 "$app" 2>/dev/null; then break; fi
        fi
        sleep .2
    done

    if kill -0 "$app" 2>/dev/null; then kill -- "-$app" 2>/dev/null || true; fi
    wait "$app" 2>/dev/null || true
    app=
    cat "$log"
    grep -q "CLAWEN_NATIVE_QA PASS $phase" "$log"
    ! grep -q 'CLAWEN_NATIVE_QA FAIL' "$log"
}

if [[ "${1:-}" == "--v004" ]]; then
    run_phase v004-first
    run_phase v004-restart
    printf '%s\n' new-large resume-anchor resume-later new-branch-bounded >"$fixture/proof/expected-v004-events"
    diff -u "$fixture/proof/expected-v004-events" "$fixture/workspace/v004-provider-events.log"
    test ! -e "$fixture/workspace/unexpected-host-probe"
    python3 qa/native-v004-storage.py "$fixture"
    sha256sum "$fixture"/proof/*.png
    printf 'Native V004 smoke PASS; private evidence: %s/proof\n' "$fixture"
    exit 0
fi

if [[ "${1:-}" == "--team" ]]; then
    run_phase team-first
    run_phase team-restart
    printf '%s\n' 'codex plan' 'claude worker-one' 'codex worker-two' 'codex report' 'codex history' 'codex context' >"$fixture/proof/expected-team-events"
    diff -u "$fixture/proof/expected-team-events" "$fixture/workspace/team-fixture-events.log"
    sha256sum "$fixture"/proof/*.png
    printf 'Native team smoke PASS; private evidence: %s/proof\n' "$fixture"
    exit 0
fi

run_phase first
run_phase restart

test "$(wc -l < "$fixture/workspace/fixture-context.log")" = "$(wc -l < "$fixture/workspace/fixture-events.log")"
grep -Fx 'new fixture-success' "$fixture/workspace/fixture-events.log"
grep -Fx 'resume fixture-resume' "$fixture/workspace/fixture-events.log"
test "$(grep -c 'fixture-retry' "$fixture/workspace/fixture-events.log")" = 2
sha256sum "$fixture"/proof/*.png
printf 'Native fixture smoke PASS; private evidence: %s/proof\n' "$fixture"
