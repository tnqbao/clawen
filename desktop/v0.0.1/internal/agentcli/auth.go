package agentcli

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// AuthStatus is the last explicit local CLI status check, not a test of
// model availability, billing, network connectivity, or token validity.
type AuthStatus string

const (
	AuthNotChecked      AuthStatus = "not_checked"
	AuthAuthenticated   AuthStatus = "authenticated"
	AuthUnauthenticated AuthStatus = "unauthenticated"

	authCheckTimeout = 5 * time.Second
	maxAuthOutput    = 64 << 10
)

type authRecord struct {
	status     AuthStatus
	executable string
	launcher   string
	binaryInfo os.FileInfo
	scriptInfo os.FileInfo
}

func authIdentity(launcher launchSpec) (authRecord, bool) {
	binary, err := os.Stat(launcher.executable)
	if err != nil {
		return authRecord{}, false
	}

	script, err := os.Stat(launcher.path)
	if err != nil {
		return authRecord{}, false
	}

	return authRecord{
		executable: launcher.executable, launcher: launcher.path,
		binaryInfo: binary, scriptInfo: script,
	}, true
}

func sameFileVersion(a, b os.FileInfo) bool {
	return a != nil && b != nil && os.SameFile(a, b) &&
		a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

func (record authRecord) matches(other authRecord) bool {
	return record.executable == other.executable && record.launcher == other.launcher &&
		sameFileVersion(record.binaryInfo, other.binaryInfo) &&
		sameFileVersion(record.scriptInfo, other.scriptInfo)
}

func (r *Registry) authStatus(config ProviderConfig, launcher launchSpec, installed bool) AuthStatus {
	record, exists := r.auth[config.ID]
	if !exists || !installed || !config.Enabled {
		return AuthNotChecked
	}

	identity, valid := authIdentity(launcher)
	if !valid || !record.matches(identity) {
		return AuthNotChecked
	}

	return record.status
}

// CheckAuthentication is an explicit local CLI command. It never launches
// model execution, logs in, opens credential files, or returns raw CLI output.
func (r *Registry) CheckAuthentication(ctx context.Context, id ProviderID) (ProviderSetting, error) {
	a, err := r.find(id)
	if err != nil {
		return ProviderSetting{}, err
	}

	r.mu.Lock()
	config := r.config(id)
	launcher, resolveErr := r.resolve(a, config)
	identity, identified := authIdentity(launcher)
	r.authChecks[id]++
	check := r.authChecks[id]
	delete(r.auth, id)

	if !config.Enabled || resolveErr != nil || !identified {
		result := r.setting(a, config)
		r.mu.Unlock()
		return result, nil
	}
	r.mu.Unlock()

	status := checkLocalAuth(ctx, id, launcher)

	r.mu.Lock()
	defer r.mu.Unlock()

	config = r.config(id)
	current, err := r.resolve(a, config)
	currentIdentity, valid := authIdentity(current)
	if r.authChecks[id] == check && config.Enabled && err == nil &&
		valid && identity.matches(currentIdentity) {
		identity.status = status
		r.auth[id] = identity
	}

	return r.setting(a, config), nil
}

func checkLocalAuth(ctx context.Context, id ProviderID, launcher launchSpec) AuthStatus {
	var args []string
	switch id {
	case Codex:
		args = []string{"login", "status"}
	case Claude:
		// Claude's auth status defaults to JSON.
		args = []string{"auth", "status"}
	default:
		return AuthNotChecked
	}

	ctx, cancel := context.WithTimeout(ctx, authCheckTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, launcher.executable, append(launcher.prefix, args...)...)
	// Status is provider-global, not a project instruction or model prompt.
	// Run from a neutral directory and inherit the same process environment.
	cmd.Dir = filepath.Dir(launcher.executable)
	cmd.WaitDelay = processWaitDelay
	configureProcess(cmd)

	var stdout, stderr authOutput
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	if ctx.Err() != nil || stdout.truncated || stderr.truncated {
		return AuthNotChecked
	}

	exitCode := 0
	if err != nil {
		exit, ok := err.(*exec.ExitError)
		if !ok {
			return AuthNotChecked
		}
		exitCode = exit.ExitCode()
	}

	switch id {
	case Codex:
		return codexAuthStatus(exitCode, stdout.Bytes(), stderr.Bytes())
	case Claude:
		return claudeAuthStatus(exitCode, stdout.Bytes())
	default:
		return AuthNotChecked
	}
}

// CLI status may include account details or a masked API key. Store only
// bounded temporary output, then reduce it to one safe enum.
type authOutput struct {
	buffer    bytes.Buffer
	truncated bool
}

func (b *authOutput) Write(p []byte) (int, error) {
	size := len(p)
	remaining := maxAuthOutput - b.buffer.Len()
	if len(p) > remaining {
		b.truncated = true
		p = p[:remaining]
	}

	_, _ = b.buffer.Write(p)
	return size, nil
}

func (b *authOutput) Bytes() []byte {
	return b.buffer.Bytes()
}

func codexAuthStatus(exitCode int, output ...[]byte) AuthStatus {
	for _, stream := range output {
		for _, line := range strings.Split(string(stream), "\n") {
			switch strings.TrimSpace(line) {
			case "Logged in using ChatGPT", "Logged in using Agent Identity",
				"Logged in using access token", "Logged in using personal access token":
				if exitCode == 0 {
					return AuthAuthenticated
				}
			case "Not logged in":
				if exitCode == 1 {
					return AuthUnauthenticated
				}
			}
		}
	}

	// An API key merely configured locally has not been verified; a generic
	// unsupported-command error or nonzero exit alone proves nothing.
	return AuthNotChecked
}

func claudeAuthStatus(exitCode int, output []byte) AuthStatus {
	var status struct {
		LoggedIn   *bool  `json:"loggedIn"`
		AuthMethod string `json:"authMethod"`
	}

	if err := json.Unmarshal(output, &status); err != nil || status.LoggedIn == nil {
		return AuthNotChecked
	}

	if exitCode == 1 && !*status.LoggedIn && status.AuthMethod == "none" {
		return AuthUnauthenticated
	}

	if exitCode == 0 && *status.LoggedIn &&
		(status.AuthMethod == "claude.ai" || status.AuthMethod == "oauth_token") {
		return AuthAuthenticated
	}

	return AuthNotChecked
}
