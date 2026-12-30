//go:build !windows

package agentcli

import "os/exec"

func lookupPackagedProvider(ProviderID) (string, error) {
	return "", exec.ErrNotFound
}
