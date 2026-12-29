#!/usr/bin/env bash
# Cross-compile and inspect only. Never executes or installs a Windows artifact.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
    "") [[ $# -eq 0 ]] || exit 2
        npm ci --offline --no-audit --no-fund
        ./packaging/build-windows.sh ;;
    --inspect-only) [[ $# -eq 1 ]] || exit 2 ;;
    *) printf 'Usage: %s [--inspect-only]\n' "$0" >&2; exit 2 ;;
esac

version="$(node scripts/check-release-version.mjs)"
out="build/windows-$version"
exe="$out/Clawen-$version-windows-amd64.exe"
inspection="$(mktemp -d "${TMPDIR:-/tmp}/clawen-windows-inspection.XXXXXX")"
trap 'rm -f "$inspection"/pe-inspection.txt "$inspection"/version-resource.bin "$inspection"/resource-inspection-copy.bin "$inspection"/version-resource.txt; rmdir "$inspection"' EXIT

python3 - "$out" "$version" <<'PYTHON'
from pathlib import Path
import re
import sys

out, version = Path(sys.argv[1]), sys.argv[2]
portable = f"Clawen-{version}-windows-amd64.exe"
installer = f"Clawen-Setup-{version}-windows-amd64.exe"
expected = {portable}

if (out / installer).is_file():
    expected.add(installer)

entries = (out / "SHA256SUMS.txt").read_text().splitlines()
names = []
for entry in entries:
    match = re.fullmatch(r"[0-9a-f]{64}  ([^/\\]+)", entry)
    assert match, f"Malformed or nonlocal manifest entry: {entry!r}"
    names.append(match[1])

assert len(names) == len(expected) and set(names) == expected, "Unexpected manifest artifact set"
assert {path.name for path in out.glob("*.exe")} == expected, "Unexpected executable artifact set"
print("PASS exact Windows artifact manifest:", ", ".join(sorted(expected)))
PYTHON
(cd "$out" && sha256sum -c --strict SHA256SUMS.txt)

file "$exe" | grep 'PE32+ executable (GUI) x86-64'
objdump -p "$exe" > "$inspection/pe-inspection.txt"
grep '^Subsystem.*Windows GUI' "$inspection/pe-inspection.txt"
# objcopy is deliberately pointed at a separate inspection copy.
objcopy --dump-section ".rsrc=$inspection/version-resource.bin" "$exe" "$inspection/resource-inspection-copy.bin"
strings -el "$inspection/version-resource.bin" > "$inspection/version-resource.txt"
grep -A1 '^FileVersion$' "$inspection/version-resource.txt" | grep -Fx "$version"
grep -A1 '^ProductVersion$' "$inspection/version-resource.txt" | grep -Fx "$version"

python3 - <<'PY'
from pathlib import Path
import re

text = Path("packaging/installer.nsi").read_text()
preflight = Path("packaging/webview2-preflight.nsh").read_text()
source = text + "\n" + preflight
init_start = text.index("Function .onInit")
init_end = text.index("FunctionEnd", init_start)
init = text[init_start:init_end]
section = text.index('Section "Clawen"')

registration = re.compile(
    r'SetRegView 32\s+'
    r'ReadRegStr \$0 HKLM "\$\{WEBVIEW2_CLIENT_KEY\}" "pv"\s+'
    r'ReadRegStr \$1 HKCU "\$\{WEBVIEW2_CLIENT_KEY\}" "pv"\s+'
    r'SetRegView 64\s+'
    r'!insertmacro WebView2RegistrationAvailable \$0 \$1 \$2'
)
gate = re.compile(
    r'\$\{If\} \$2 != 1\s+MessageBox MB_ICONSTOP\|MB_OK '
    r'"\$\(RequiresWebView2\)" /SD IDOK\s+SetErrorLevel [1-9]\d*\s+'
    r'Abort\s+\$\{EndIf\}'
)
decision = re.compile(
    r'\$\{VersionCompare\} "\$\{machineVersion\}" "0\.0\.0\.0" \$\{result\}\s+'
    r'\$\{If\} \$\{result\} != 1\s+'
    r'\$\{VersionCompare\} "\$\{userVersion\}" "0\.0\.0\.0" \$\{result\}\s+'
    r'\$\{EndIf\}\s+\$\{If\} \$\{result\} != 1\s+'
    r'StrCpy \$\{result\} 0\s+\$\{EndIf\}'
)
registry_checked = registration.search(init)
abort_gate = gate.search(init)
writes = r'(?im)^\s*(?:File\s|Write(?:Reg|Uninstaller)|Create(?:Directory|ShortCut)|SetOutPath\s|Delete|RMDir\s)'
exec_or_download = r'(?im)^\s*(?:(?:Exec(?:Wait|Shell(?:Wait)?)?)\s|(?:nsisdl|inetc|nsisunz)::)'

checks = {
    "per-user permissions": "RequestExecutionLevel user" in text,
    "user application path": r'InstallDir "$LOCALAPPDATA\Programs\Clawen"' in text,
    "no recursive removal": "rmdir /r" not in text.lower(),
    "no third-party installer downloads": not re.search(exec_or_download, source),
    "no automatic executable launch": "!define MUI_FINISHPAGE_RUN_NOTCHECKED" in text and not re.search(exec_or_download, source),
    "no startup shortcut": "$SMSTARTUP" not in text,
    "user-only registry writes": all("HKCU " in line for line in text.splitlines() if line.strip().startswith(("WriteReg", "DeleteReg"))),
    "no application-data deletion": all("APPDATA" not in line and "clawen\\" not in line.lower() for line in text.splitlines() if line.strip().startswith(("Delete ", "RMDir ")) and "$INSTDIR" not in line and "$SMPROGRAMS" not in line),
    "runtime prerequisite check": (
        '!include "webview2-preflight.nsh"' in text
        and init_end < section
        and not re.search(writes, text[:section])
        and not re.search(writes, preflight)
        and registry_checked is not None and abort_gate is not None
        and registry_checked.end() < abort_gate.start()
        and bool(decision.search(preflight))
        and r'!define WEBVIEW2_CLIENT_KEY "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"' in preflight
    ),
}
for name, passed in checks.items():
    print(("PASS" if passed else "FAIL") + " installer source: " + name)
assert all(checks.values()), "Installer source safety check failed"
PY
printf 'Windows artifact inspection and static installer safety PASS; no Windows execution or signing check performed.\n'
