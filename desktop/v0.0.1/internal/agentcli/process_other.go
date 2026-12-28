//go:build !unix

package agentcli

import "os/exec"

func configureProcess(_ *exec.Cmd) {
	// CommandContext terminates the direct child on non-Unix platforms.
}
