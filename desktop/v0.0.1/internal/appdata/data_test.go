package appdata

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestPrivateDirectoryAndExclusiveLock(t *testing.T) {
	path := filepath.Join(t.TempDir(), "clawen")
	first, err := openDirectory(path)
	if err != nil {
		t.Fatal(err)
	}

	if first.DatabasePath != filepath.Join(path, databaseName) {
		t.Fatalf("unexpected database path: %s", first.DatabasePath)
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}

	if runtime.GOOS != "windows" && info.Mode().Perm() != 0700 {
		t.Fatalf("data permissions: %o", info.Mode().Perm())
	}

	second, err := openDirectory(path)
	if !errors.Is(err, ErrInUse) {
		if second != nil {
			second.Close()
		}

		first.Close()
		t.Fatalf("second instance should be rejected: %v", err)
	}

	if err := first.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := openDirectory(path)
	if err != nil {
		t.Fatalf("lock was not released: %v", err)
	}

	reopened.Close()
}
