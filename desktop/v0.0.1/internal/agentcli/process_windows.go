package agentcli

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

func configureProcess(cmd *exec.Cmd) {
	// The Wails executable is a GUI subsystem process. A console-subsystem
	// provider would get a new visible console on each launch unless we
	// explicitly disable console creation. It still uses the normal pipes.
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: windows.CREATE_NO_WINDOW,
	}

	// Keep CommandContext's native child cancellation and WaitDelay.
	// Interactive terminals use their own independent ConPTY launcher.
}
