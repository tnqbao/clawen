package agentcli

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

func validateExecutable(provider Provider, path string) (string, error) {
	canonical, header, err := executableHeader(path)
	if err != nil || !supportedExecutable(provider, canonical, header) {
		return "", ErrExecutable
	}

	return canonical, nil
}

func executableHeader(path string) (string, []byte, error) {
	if !filepath.IsAbs(path) || strings.ContainsRune(path, 0) {
		return "", nil, ErrExecutable
	}

	canonical, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return "", nil, ErrExecutable
	}

	info, err := os.Stat(canonical)
	if err != nil || !info.Mode().IsRegular() {
		return "", nil, ErrExecutable
	}

	if runtime.GOOS != "windows" && info.Mode().Perm()&0111 == 0 {
		return "", nil, ErrExecutable
	}

	// Read only the format header, never execute the selected file to test it.
	file, err := os.Open(canonical)
	if err != nil {
		return "", nil, ErrExecutable
	}
	defer file.Close()

	header := make([]byte, 128)
	count, err := io.ReadFull(file, header)
	if err != nil && err != io.ErrUnexpectedEOF {
		return "", nil, ErrExecutable
	}

	return canonical, header[:count], nil
}

func supportedExecutable(provider Provider, path string, header []byte) bool {
	return nativeExecutable(provider.Executable, path, header) ||
		isKnownNodeLauncher(provider.ID, path, header)
}

func nativeExecutable(name, path string, header []byte) bool {
	base := filepath.Base(path)
	switch runtime.GOOS {
	case "windows":
		return strings.EqualFold(base, name+".exe") && bytes.HasPrefix(header, []byte("MZ"))
	case "linux":
		return base == name && bytes.HasPrefix(header, []byte{0x7f, 'E', 'L', 'F'})
	case "darwin":
		return base == name && isMachO(header)
	default:
		return false
	}
}

func isMachO(header []byte) bool {
	if len(header) < 4 {
		return false
	}

	switch string(header[:4]) {
	case "\xfe\xed\xfa\xce", "\xce\xfa\xed\xfe", "\xfe\xed\xfa\xcf", "\xcf\xfa\xed\xfe", "\xca\xfe\xba\xbe", "\xbe\xba\xfe\xca", "\xca\xfe\xba\xbf", "\xbf\xba\xfe\xca":
		return true
	default:
		return false
	}
}

func nodeLauncherRelativePath(id ProviderID) string {
	switch id {
	case Codex:
		return "node_modules/@openai/codex/bin/codex.js"
	case Claude:
		return "node_modules/@anthropic-ai/claude-code/cli.js"
	default:
		return ""
	}
}

func nodeLauncherPath(id ProviderID, path string) bool {
	relative := nodeLauncherRelativePath(id)
	if relative == "" {
		return false
	}

	path = filepath.ToSlash(path)
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
	}

	return strings.HasSuffix(path, "/"+relative)
}

func isKnownNodeLauncher(id ProviderID, path string, header []byte) bool {
	if !bytes.HasPrefix(header, []byte("#!/usr/bin/env node\n")) &&
		!bytes.HasPrefix(header, []byte("#!/usr/bin/env node\r\n")) {
		return false
	}

	return nodeLauncherPath(id, path)
}
