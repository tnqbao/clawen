package workspacehost

import "strings"

// Keep old saved profiles readable, but reject protected locations when a
// profile is saved, probed or used for execution. The remote shell additionally
// verifies physical cwd before discovery or execution.
func safeRemoteProjectPath(path string) bool {
	if !validProjectPath(path) {
		return false
	}
	for _, part := range strings.FieldsFunc(path, func(r rune) bool { return r == '/' || r == '\\' }) {
		if strings.HasPrefix(part, ".") {
			return false
		}
		switch strings.ToLower(part) {
		case "credentials", "secrets", "keyrings", "appdata":
			return false
		}
	}
	return true
}

func safeRemoteProfilePath(profile Profile) bool {
	if !safeRemoteProjectPath(profile.ProjectPath) {
		return false
	}
	if profile.Kind != WSL {
		return true
	}
	// A Windows drive is not a native WSL workspace, even before a probe.
	parts := strings.Split(strings.TrimPrefix(profile.ProjectPath, "/"), "/")
	if len(parts) >= 2 && parts[0] == "mnt" && len(parts[1]) == 1 {
		drive := parts[1][0]
		if drive >= 'a' && drive <= 'z' || drive >= 'A' && drive <= 'Z' {
			return false
		}
	}
	return true
}

// POSIX-only remote guard. WSL can interoperate with Windows; restrict cwd
// and executable resolution to the distribution's root filesystem. Reject
// ordinary drive mounts explicitly as well as alternate mount locations.
const remoteWorkspaceGuard = `expected_path="$1"
transport="$2"
same_linux_filesystem() {
 case "$1" in /mnt/[A-Za-z]|/mnt/[A-Za-z]/*) return 1 ;; esac
 root_device=$(/usr/bin/stat -c %d -- /) || return 1
 target_device=$(/usr/bin/stat -c %d -- "$1") || return 1
 test -n "$root_device" && test "$root_device" = "$target_device"
}
command cd -P "$expected_path" || exit 1
physical_path=$(command pwd -P) || exit 1
test "$physical_path" = "$expected_path" || exit 1
if test "$transport" = wsl; then
 same_linux_filesystem "$physical_path" || exit 1
fi`

// WSL typically appends the Windows PATH. Keep only native directories,
// with no empty or relative elements. Resolve again at launch instead of
// trusting an earlier discovery result or a symbolic link into a drive.
const remoteProviderGuard = `
test -x /usr/bin/timeout && test -x /usr/bin/readlink || exit 1
# Noninteractive SSH does not load interactive shell startup files. Include
# common user-local CLI locations without executing or sourcing those files.
append_user_provider_path() {
 case "${HOME:-}" in /*) ;; *) return 0 ;; esac
 case "$HOME" in *:*) return 0 ;; esac
 for entry in "$HOME/.local/bin" "$HOME/.local/node/bin" "$HOME/.npm-global/bin" "$HOME/bin"; do
  test -d "$entry" || continue
  case ":${PATH:-}:" in *":$entry:"*) continue ;; esac
  PATH="${PATH:+$PATH:}$entry"
 done
 export PATH
}
append_user_provider_path
if test "$transport" = wsl; then
 # Agent execution may not use WSL Windows interoperability. An unknown
 # kernel registration is not proof it is disabled.
 test -z "${WSL_INTEROP:-}" || exit 1
 test -r /proc/sys/fs/binfmt_misc/status || exit 1
 for interop in /proc/sys/fs/binfmt_misc/WSLInterop*; do
  test -e "$interop" || continue
  IFS= read -r interop_state < "$interop" || exit 1
  test "$interop_state" = disabled || exit 1
 done
 native_path=
 previous_ifs=$IFS
 IFS=:
 set -f
 for entry in $PATH; do
  case "$entry" in /*) ;; *) continue ;; esac
  resolved_entry=$(/usr/bin/readlink -f -- "$entry") || continue
  test -d "$resolved_entry" || continue
  same_linux_filesystem "$resolved_entry" || continue
  if test -n "$native_path"; then
   native_path="$native_path:$resolved_entry"
  else
   native_path="$resolved_entry"
  fi
 done
 set +f
 IFS=$previous_ifs
 test -n "$native_path" || exit 1
 PATH=$native_path
 export PATH
fi
resolve_provider() {
 candidate=$(command -v "$1") || return 1
 case "$candidate" in /*) ;; *) return 1 ;; esac
 resolved=$(/usr/bin/readlink -f -- "$candidate") || return 1
 test -f "$resolved" && test -x "$resolved" || return 1
 if test "$transport" = wsl; then
  same_linux_filesystem "$resolved" || return 1
  # npm entrypoints commonly use /usr/bin/env node. Exclude a Windows node
  # symlink even if its containing PATH directory is on the Linux filesystem.
  node=$(command -v node 2>/dev/null) || node=
  if test -n "$node"; then
   case "$node" in /*) ;; *) return 1 ;; esac
   node_path=$(/usr/bin/readlink -f -- "$node") || return 1
   same_linux_filesystem "$node_path" || return 1
  fi
 fi
 printf '%s\n' "$resolved"
}`
