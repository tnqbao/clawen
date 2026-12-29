//go:build !unix && !windows

package agentcli

import "os/exec"

func startCommand(cmd *exec.Cmd) (func(), error) {
	// CommandContext terminates the direct child on non-Unix platforms.
	if err := cmd.Start(); err != nil {
		return nil, err
	}

	return func() {}, nil
}
