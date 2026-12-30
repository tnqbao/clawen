package workspacehost

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
)

func nativeWindowsHelper(kind Kind) (string, error) {
	dir, err := windows.GetSystemDirectory()
	if err != nil || !filepath.IsAbs(dir) {
		return "", errExecutable
	}
	switch kind {
	case WSL:
		dir = filepath.Join(dir, "wsl.exe")
	case SSH:
		dir = filepath.Join(dir, "OpenSSH", "ssh.exe")
	default:
		return "", errExecutable
	}
	info, err := os.Stat(dir)
	if err != nil || !info.Mode().IsRegular() {
		return "", errExecutable
	}
	return dir, nil
}

func configureProcess(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}
