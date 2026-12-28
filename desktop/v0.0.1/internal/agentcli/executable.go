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
	if !filepath.IsAbs(path) || strings.ContainsRune(path, 0) {
		return "", ErrExecutable
	}

	canonical, err := filepath.EvalSymlinks(filepath.Clean(path))
	if err != nil {
		return "", ErrExecutable
	}

	info, err := os.Stat(canonical)
	if err != nil || !info.Mode().IsRegular() {
		return "", ErrExecutable
	}

	if runtime.GOOS != "windows" && info.Mode().Perm()&0111 == 0 {
		return "", ErrExecutable
	}

	// Read only the format header, never execute the selected file to test it.
	file, err := os.Open(canonical)
	if err != nil {
		return "", ErrExecutable
	}
	defer file.Close()

	header := make([]byte, 128)
	count, err := io.ReadFull(file, header)
	if err != nil && err != io.ErrUnexpectedEOF {
		return "", ErrExecutable
	}

	if !supportedExecutable(provider, canonical, header[:count]) {
		return "", ErrExecutable
	}

	return canonical, nil
}

func supportedExecutable(provider Provider, path string, header []byte) bool {
	name := filepath.Base(path)

	switch runtime.GOOS {
	case "windows":
		return strings.EqualFold(name, provider.Executable+".exe") && bytes.HasPrefix(header, []byte("MZ"))
	case "linux":
		if name == provider.Executable && bytes.HasPrefix(header, []byte{0x7f, 'E', 'L', 'F'}) {
			return true
		}
	case "darwin":
		if name == provider.Executable && isMachO(header) {
			return true
		}
	}

	return isKnownNodeLauncher(provider.ID, path, header)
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

func isKnownNodeLauncher(id ProviderID, path string, header []byte) bool {
	if !bytes.HasPrefix(header, []byte("#!/usr/bin/env node\n")) &&
		!bytes.HasPrefix(header, []byte("#!/usr/bin/env node\r\n")) {
		return false
	}

	path = filepath.ToSlash(path)
	switch id {
	case Codex:
		return strings.HasSuffix(path, "/node_modules/@openai/codex/bin/codex.js")
	case Claude:
		return strings.HasSuffix(path, "/node_modules/@anthropic-ai/claude-code/cli.js")
	default:
		return false
	}
}
