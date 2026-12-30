//go:build !windows

package workspacehost

import "os/exec"

func nativeWindowsHelper(Kind) (string, error) { return "", errExecutable }
func configureProcess(*exec.Cmd)               {}
