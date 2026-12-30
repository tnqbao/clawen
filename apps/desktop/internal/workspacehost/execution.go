package workspacehost

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"
)

const (
	// RemoteRunLimit is enforced by the Linux timeout helper, independently of
	// the client. A disconnected transport cannot prove remote termination.
	RemoteRunLimit  = 20 * time.Minute
	remoteKillGrace = 2 * time.Second
	remoteShell     = "/bin/sh"
)

var (
	ErrExecutionHost   = errors.New("remote execution host is invalid or unavailable")
	ErrRemoteDiscovery = errors.New("remote provider discovery failed")
	ErrResumeScope     = errors.New("remote session belongs to another host or workspace")
)

// Target is an immutable snapshot of an explicitly selected, saved profile.
// A rename does not invalidate sessions; changes to connection identity or
// workspace path do. Scope is non-secret metadata for durable session binding.
type Target struct {
	profile Profile
	scope   string
}

func NewTarget(profile Profile) (Target, error) {
	if profile.ID == "" || validate(profile) != nil || !safeRemoteProfilePath(profile) || (profile.Kind == SSH && profile.User == "") {
		return Target{}, ErrExecutionHost
	}

	identity := profile
	identity.Name = ""
	data, err := json.Marshal(identity)
	if err != nil {
		return Target{}, ErrExecutionHost
	}

	hash := sha256.Sum256(data)
	return Target{profile: profile, scope: hex.EncodeToString(hash[:])}, nil
}

func (t Target) ProfileID() string   { return t.profile.ID }
func (t Target) Scope() string       { return t.scope }
func (t Target) ProjectPath() string { return t.profile.ProjectPath }

func (t Target) ValidateResume(sessionID, scope string) error {
	if t.scope == "" {
		return ErrExecutionHost
	}

	if sessionID != "" && scope != t.scope {
		return ErrResumeScope
	}

	if sessionID == "" && scope != "" && scope != t.scope {
		return ErrResumeScope
	}

	return nil
}

// Command is a locally launched transport, never a shell command string.
// Only SSH's remote command requires shell serialization (all argv quoted).
type Command struct {
	Executable string
	Args       []string
}

type ProviderDiscovery struct {
	Codex  bool `json:"codex"`
	Claude bool `json:"claude"`
}

func validProvider(name string) bool { return name == "codex" || name == "claude" }

const discoveryScript = remoteWorkspaceGuard + remoteProviderGuard + `
for provider in codex claude; do
 if resolve_provider "$provider" >/dev/null; then
  printf '%s=1\n' "$provider"
 else
  printf '%s=0\n' "$provider"
 fi
done`

const launchScript = remoteWorkspaceGuard + remoteProviderGuard + `
shift 2
duration=$1
grace=$2
provider=$3
shift 3
provider_path=$(resolve_provider "$provider") || exit 1
exec /usr/bin/timeout "$grace" "$duration" "$provider_path" "$@"`

func (t Target) plan(find executableFinder, script string, arguments []string, discardInput bool) (Command, error) {
	if t.scope == "" {
		return Command{}, ErrExecutionHost
	}

	exe, err := find(t.profile.Kind)
	if err != nil {
		return Command{}, ErrExecutionHost
	}

	return Command{Executable: exe, Args: remoteCommandArgs(t.profile, script, arguments, discardInput)}, nil
}

func remoteCommandArgs(profile Profile, script string, arguments []string, discardInput bool) []string {
	argv := append([]string{remoteShell, "-c", script, "clawen", profile.ProjectPath, string(profile.Kind)}, arguments...)
	if profile.Kind == WSL {
		return append([]string{"--distribution", profile.Distribution, "--exec"}, argv...)
	}
	quoted := make([]string, len(argv))
	for i, token := range argv {
		quoted[i] = shellQuote(token)
	}
	return append(sshArgs(profile, discardInput), "--", profile.Host, strings.Join(quoted, " "))
}
func (t Target) ProviderCommand(provider string, arguments []string) (Command, error) {
	return t.providerCommand(findExecutable, provider, arguments)
}

func (t Target) providerCommand(find executableFinder, provider string, arguments []string) (Command, error) {
	if !validProvider(provider) {
		return Command{}, ErrExecutionHost
	}

	for _, value := range arguments {
		if strings.ContainsRune(value, 0) {
			return Command{}, ErrExecutionHost
		}
	}

	duration := strconv.FormatInt(int64(RemoteRunLimit/time.Second), 10) + "s"
	grace := strconv.FormatInt(int64(remoteKillGrace/time.Second), 10) + "s"
	argv := append([]string{duration, "--kill-after=" + grace, provider}, arguments...)
	return t.plan(find, launchScript, argv, false)
}

// Discover performs one non-inference command on the explicitly selected
// host. It checks PATH presence only, never authentication or credentials.
func (t Target) Discover(ctx context.Context) (ProviderDiscovery, error) {
	return t.discover(ctx, findExecutable, runCommand)
}

func (t Target) discover(ctx context.Context, find executableFinder, run commandRunner) (ProviderDiscovery, error) {
	command, err := t.plan(find, discoveryScript, nil, true)
	if err != nil {
		return ProviderDiscovery{}, err
	}

	bounded, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()

	output, err := run(bounded, command.Executable, command.Args)
	if err != nil {
		if ctx.Err() != nil {
			return ProviderDiscovery{}, ctx.Err()
		}
		return ProviderDiscovery{}, ErrRemoteDiscovery
	}

	return parseProviderDiscovery(output)
}

func parseProviderDiscovery(output []byte) (ProviderDiscovery, error) {
	lines := strings.Split(strings.TrimSuffix(strings.ReplaceAll(string(output), "\r\n", "\n"), "\n"), "\n")
	if len(lines) != 2 {
		return ProviderDiscovery{}, ErrRemoteDiscovery
	}

	values := make(map[string]bool, 2)
	for _, line := range lines {
		name, value, ok := strings.Cut(line, "=")
		if !ok || !validProvider(name) || (value != "0" && value != "1") {
			return ProviderDiscovery{}, ErrRemoteDiscovery
		}
		if _, duplicate := values[name]; duplicate {
			return ProviderDiscovery{}, ErrRemoteDiscovery
		}
		values[name] = value == "1"
	}

	return ProviderDiscovery{Codex: values["codex"], Claude: values["claude"]}, nil
}
