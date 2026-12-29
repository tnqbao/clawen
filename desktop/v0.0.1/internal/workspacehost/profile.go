// Package workspacehost owns explicit, non-secret host profiles and bounded
// connection probes. It does not make remote profiles executable workspaces.
package workspacehost

import (
	"errors"
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

type Kind string

const (
	Local   Kind = "local"
	WSL     Kind = "wsl"
	SSH     Kind = "ssh"
	LocalID      = "local"
)

var (
	ErrProfile  = errors.New("invalid workspace host: specify a name, host or distribution, and an absolute project directory")
	ErrStore    = errors.New("could not read or save workspace host profiles")
	ErrNotFound = errors.New("workspace host profile not found")
	ErrLocal    = errors.New("local workspace host is built in and cannot be changed")
	ErrLimit    = errors.New("workspace host profile limit reached")
)

type Profile struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Kind         Kind   `json:"kind"`
	Distribution string `json:"distribution,omitempty"`
	Host         string `json:"host,omitempty"`
	User         string `json:"user,omitempty"`
	Port         int    `json:"port,omitempty"`
	ProjectPath  string `json:"projectPath,omitempty"`
}

type Host struct {
	Profile
	CanTest    bool `json:"canTest"`
	CanExecute bool `json:"canExecute"`
}

var (
	hostPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	userPattern = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$`)
	idPattern   = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

func builtIn() Host {
	return Host{Profile: Profile{ID: LocalID, Name: "This computer", Kind: Local}, CanExecute: true}
}

func validText(value string, limit int) bool {
	if value == "" || len(value) > limit || !utf8.ValidString(value) || strings.TrimSpace(value) != value {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return false
		}
	}
	return true
}

func validDistribution(value string) bool {
	if !validText(value, 128) || strings.HasPrefix(value, "-") {
		return false
	}
	for _, r := range value {
		if !(unicode.IsLetter(r) || unicode.IsNumber(r) || strings.ContainsRune(" ._-", r)) {
			return false
		}
	}
	return true
}

func validProjectPath(value string) bool {
	return validText(value, 1024) && strings.HasPrefix(value, "/") &&
		value != "/" && path.Clean(value) == value
}

func validate(p Profile) error {
	if p.ID != "" && !idPattern.MatchString(p.ID) {
		return ErrProfile
	}
	if !validText(p.Name, 100) || !validProjectPath(p.ProjectPath) {
		return ErrProfile
	}
	switch p.Kind {
	case WSL:
		if !validDistribution(p.Distribution) || p.Host != "" || p.User != "" || p.Port != 0 {
			return ErrProfile
		}
	case SSH:
		if !hostPattern.MatchString(p.Host) || strings.HasSuffix(p.Host, ".") ||
			(p.User != "" && !userPattern.MatchString(p.User)) ||
			p.Port < 1 || p.Port > 65535 || p.Distribution != "" {
			return ErrProfile
		}
	default:
		return ErrProfile
	}
	return nil
}
