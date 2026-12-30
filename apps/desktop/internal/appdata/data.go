// Package appdata locates private local state and prevents concurrent recovery
// of the same SQLite database by two application instances.
package appdata

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
)

const (
	databaseName         = "sessions.sqlite3"
	providerSettingsName = "providers.json"
)

var ErrInUse = errors.New("another Clawen instance is using this data directory")

type Directory struct {
	DatabasePath         string
	ProviderSettingsPath string
	lock                 *os.File
	root                 string
}

func Open() (*Directory, error) {
	base, err := dataHome()
	if err != nil {
		return nil, err
	}

	return openDirectory(filepath.Join(base, "clawen"))
}

func dataHome() (string, error) {
	if value := os.Getenv("CLAWEN_DATA_HOME"); value != "" {
		if !filepath.IsAbs(value) {
			return "", errors.New("review profile path must be absolute")
		}
		return value, nil
	}

	switch runtime.GOOS {
	case "linux":
		if value := os.Getenv("XDG_DATA_HOME"); filepath.IsAbs(value) {
			return value, nil
		}

		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}

		return filepath.Join(home, ".local", "share"), nil
	case "windows":
		if value := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(value) {
			return value, nil
		}
	}

	return os.UserConfigDir()
}

func openDirectory(path string) (*Directory, error) {
	if err := os.MkdirAll(path, 0700); err != nil {
		return nil, err
	}

	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}

	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("Clawen data directory must be a regular directory")
	}

	if runtime.GOOS != "windows" && info.Mode().Perm() != 0700 {
		if err := os.Chmod(path, 0700); err != nil {
			return nil, err
		}
	}

	root, err := filepath.EvalSymlinks(path)
	if err != nil || !filepath.IsAbs(root) {
		return nil, errors.New("could not resolve Clawen data directory")
	}

	lock, err := os.OpenFile(filepath.Join(path, "instance.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}

	if err := lockExclusive(lock); err != nil {
		lock.Close()
		return nil, ErrInUse
	}

	return &Directory{
		DatabasePath:         filepath.Join(path, databaseName),
		ProviderSettingsPath: filepath.Join(path, providerSettingsName),
		lock:                 lock,
		root:                 root,
	}, nil
}

// Close releases the OS lock. The lock file is deliberately retained:
// replacing it could allow two processes to acquire locks on different inodes.
func (d *Directory) Close() error {
	return d.lock.Close()
}

// WorkspaceHostsPath locates non-secret host profiles beside local provider
// settings. Existing databases do not need a schema migration.
func (d *Directory) WorkspaceHostsPath() string {
	if d == nil || d.root == "" {
		return ""
	}
	return filepath.Join(d.root, "workspace-hosts.json")
}
