package agentcli

import (
	"errors"
	"strings"
)

const maxDiagnosticBytes = 32 << 10

var (
	ErrCLIStart     = errors.New("Could not start the agent CLI. Check the configured executable and working directory.")
	ErrCLIAuth      = errors.New("The agent CLI reports an authentication error. Check sign-in in Provider settings.")
	ErrCLIArguments = errors.New("The installed CLI rejected Clawen's command or configuration. Check the supported CLI version.")
	ErrCLITrust     = errors.New("The CLI rejected the workspace or sandbox permissions. Check the selected directory and CLI trust configuration.")
	ErrCLIQuota     = errors.New("The agent provider reports a usage or rate limit. Check quota before retrying.")
	ErrCLINetwork   = errors.New("The CLI could not connect to its provider. Check the network and provider availability.")
)

// diagnosticBuffer keeps only a bounded stderr tail, solely for mapping
// known local errors into fixed messages. Raw stderr is never exposed.
type diagnosticBuffer struct{ tail []byte }

func (b *diagnosticBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if n >= maxDiagnosticBytes {
		b.tail = append(b.tail[:0], p[n-maxDiagnosticBytes:]...)
		return n, nil
	}

	if excess := len(b.tail) + n - maxDiagnosticBytes; excess > 0 {
		copy(b.tail, b.tail[excess:])
		b.tail = b.tail[:len(b.tail)-excess]
	}
	b.tail = append(b.tail, p...)
	return n, nil
}

func (b *diagnosticBuffer) classify() error {
	defer clear(b.tail)
	return classifyFailure(string(b.tail))
}

func classifyFailure(raw string) error {
	text := strings.ToLower(raw)
	switch {
	case containsAny(text, "unexpected argument", "unrecognized option", "unknown option", "unknown argument", "unknown feature", "invalid value", "failed to load config", "error loading config", "invalid configuration"):
		return ErrCLIArguments
	case containsAny(text, "not a trusted directory", "not in a trusted directory", "not trusted", "untrusted directory", "permission denied", "operation not permitted", "sandbox setup", "failed to create sandbox"):
		return ErrCLITrust
	case containsAny(text, "not logged in", "not signed in", "authentication failed", "unauthorized", "invalid api key", "invalid_api_key", "authentication_error", "401 unauthorized", "status code: 401", "status 401"):
		return ErrCLIAuth
	case containsAny(text, "rate limit", "rate_limit", "usage limit", "quota exceeded", "insufficient_quota", "workspace is out of credits", "status 429", "status code: 429", "429 too many requests"):
		return ErrCLIQuota
	case containsAny(text, "connection refused", "connection reset", "failed to connect", "could not resolve host", "network is unreachable", "dns error", "stream disconnected", "transport error"):
		return ErrCLINetwork
	}
	return nil
}

func containsAny(s string, patterns ...string) bool {
	for _, pattern := range patterns {
		if strings.Contains(s, pattern) {
			return true
		}
	}
	return false
}
