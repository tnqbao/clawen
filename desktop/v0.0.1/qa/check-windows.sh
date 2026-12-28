#!/usr/bin/env bash
# Cross-compile and inspect only. Never executes or installs a Windows artifact.
set -euo pipefail
cd "$(dirname "$0")/.."
npm ci --offline --no-audit --no-fund

version="$(node -p 'require("./package.json").version')"
./packaging/build-windows.sh
out="build/windows-$version"
exe="$out/Clawen-$version-windows-amd64.exe"

file "$exe" | grep 'PE32+ executable (GUI) x86-64'
objdump -p "$exe" > "$out/pe-inspection.txt"
grep '^Subsystem.*Windows GUI' "$out/pe-inspection.txt"
# objcopy is deliberately pointed at a separate inspection copy.
objcopy --dump-section ".rsrc=$out/version-resource.bin" "$exe" "$out/resource-inspection-copy.bin"
strings -el "$out/version-resource.bin" > "$out/version-resource.txt"
grep -A1 '^FileVersion$' "$out/version-resource.txt" | grep -Fx "$version"
grep -A1 '^ProductVersion$' "$out/version-resource.txt" | grep -Fx "$version"
(cd "$out" && sha256sum -c SHA256SUMS.txt)

python3 - <<'PY'
from pathlib import Path
text = Path("packaging/installer.nsi").read_text()
checks = {
    "per-user permissions": "RequestExecutionLevel user" in text,
    "user application path": r'InstallDir "$LOCALAPPDATA\Programs\Clawen"' in text,
    "no recursive removal": "rmdir /r" not in text.lower(),
    "no third-party installer downloads": "nsisdl" not in text.lower() and "inetc" not in text.lower(),
    "no automatic executable launch": "!define MUI_FINISHPAGE_RUN_NOTCHECKED" in text and "ExecWait" not in text,
    "no startup shortcut": "$SMSTARTUP" not in text,
    "user-only registry writes": all("HKCU " in line for line in text.splitlines() if line.strip().startswith(("WriteReg", "DeleteReg"))),
    "no application-data deletion": all("APPDATA" not in line and "clawen\\" not in line.lower() for line in text.splitlines() if line.strip().startswith(("Delete ", "RMDir ")) and "$INSTDIR" not in line and "$SMPROGRAMS" not in line),
    "runtime prerequisite check": "WebView2 Runtime is required" in text,
}
for name, passed in checks.items():
    print(("PASS" if passed else "FAIL") + " installer source: " + name)
assert all(checks.values()), "Installer source safety check failed"
PY
printf 'Windows cross-build and static installer safety PASS; no Windows execution or signing check performed.\n'
