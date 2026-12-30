package agentcli

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

type launchSpec struct {
	source     ProviderSource
	path       string
	executable string
	prefix     []string
}

// A known npm launcher uses an explicit native Node executable. In particular,
// a graphical app may not inherit the user's shell PATH, even when the user
// has selected a valid npm package's CLI file.
func resolveLauncher(provider Provider, path string) (launchSpec, error) {
	canonical, err := filepath.EvalSymlinks(path)
	if err != nil {
		return launchSpec{path: path}, ErrProviderNotInstalled
	}

	if !nodeLauncherPath(provider.ID, canonical) {
		return launchSpec{path: canonical, executable: canonical}, nil
	}

	if _, err := validateExecutable(provider, canonical); err != nil {
		return launchSpec{path: canonical}, ErrProviderNotInstalled
	}

	node, err := discoverNode(canonical)
	if err != nil {
		return launchSpec{path: canonical}, err
	}

	return launchSpec{
		path: canonical, executable: node, prefix: []string{canonical},
	}, nil
}

func discoverNode(launcher string) (string, error) {
	normalized := filepath.ToSlash(launcher)
	searchPath := normalized
	if runtime.GOOS == "windows" {
		searchPath = strings.ToLower(normalized)
	}

	index := strings.LastIndex(searchPath, "/node_modules/")
	if index < 0 {
		return "", ErrProviderNotInstalled
	}

	parent := filepath.FromSlash(normalized[:index])
	name := "node"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}

	candidates := []string{
		filepath.Join(parent, name),
		filepath.Join(parent, "bin", name),
	}

	// Global npm installations from Node distributions (e.g. nvm) commonly
	// store packages under PREFIX/lib/node_modules and the binary in PREFIX/bin.
	if filepath.Base(parent) == "lib" {
		candidates = append(candidates, filepath.Join(filepath.Dir(parent), "bin", name))
	}

	if runtime.GOOS == "windows" {
		if programFiles := os.Getenv("ProgramFiles"); filepath.IsAbs(programFiles) {
			candidates = append(candidates, filepath.Join(programFiles, "nodejs", name))
		}
	}

	if path, err := exec.LookPath(name); err == nil {
		candidates = append(candidates, path)
	}

	for _, candidate := range candidates {
		canonical, header, err := executableHeader(candidate)
		if err == nil && nativeExecutable("node", canonical, header) {
			return canonical, nil
		}
	}

	return "", ErrProviderNotInstalled
}

// On Windows npm normally exposes .cmd shims, which we cannot invoke safely
// with argv boundaries. Discover only the known package launcher in PATH
// directories, and later use an explicit native Node interpreter instead.
func lookupWindowsProvider(name string) (string, error) {
	if path, err := exec.LookPath(name + ".exe"); err == nil {
		return path, nil
	}

	relative := nodeLauncherRelativePath(ProviderID(name))
	if relative == "" {
		return "", exec.ErrNotFound
	}

	for _, directory := range filepath.SplitList(os.Getenv("PATH")) {
		if !filepath.IsAbs(directory) {
			continue
		}

		path := filepath.Join(directory, filepath.FromSlash(relative))
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			return path, nil
		}
	}

	return "", exec.ErrNotFound
}
