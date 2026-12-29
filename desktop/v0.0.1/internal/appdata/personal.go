package appdata

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
)

const personalChatDirectory = "personal-chat"

// PersonalFolder returns an app-owned workspace for one persisted identity.
// The identity is hashed rather than used as a filesystem path. No project,
// user-home directory, database directory or provider configuration is used
// as the provider's working directory.
func (d *Directory) PersonalFolder(agentID string) (string, error) {
	if agentID == "" || d == nil || d.root == "" {
		return "", errors.New("personal chat workspace unavailable")
	}

	base, err := filepath.EvalSymlinks(d.root)
	if err != nil || base != d.root {
		return "", errors.New("personal chat workspace unavailable")
	}

	root := filepath.Join(base, personalChatDirectory)
	if err := privateScratchDirectory(root); err != nil {
		return "", err
	}

	key := sha256.Sum256([]byte(agentID))
	path := filepath.Join(root, hex.EncodeToString(key[:]))
	if err := privateScratchDirectory(path); err != nil {
		return "", err
	}

	return path, nil
}

func privateScratchDirectory(path string) error {
	if err := os.Mkdir(path, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return errors.New("could not create personal chat workspace")
	}

	info, err := os.Lstat(path)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("personal chat workspace is not a regular directory")
	}

	resolved, err := filepath.EvalSymlinks(path)
	if err != nil || resolved != path {
		return errors.New("personal chat workspace cannot resolve outside app data")
	}

	if runtime.GOOS == "windows" || info.Mode().Perm() == 0700 {
		return nil
	}

	if err := os.Chmod(path, 0700); err != nil {
		return errors.New("could not protect personal chat workspace")
	}

	return nil
}
