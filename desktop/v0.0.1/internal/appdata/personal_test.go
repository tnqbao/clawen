package appdata

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestPersonalFolderIsPrivateStableAndIndependent(t *testing.T) {
	base := filepath.Join(t.TempDir(), "clawen")
	data, err := openDirectory(base)
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()

	// Legacy IDs are not assumed to be filename-safe.
	first, err := data.PersonalFolder("../../legacy/agent")
	if err != nil {
		t.Fatal(err)
	}

	again, err := data.PersonalFolder("../../legacy/agent")
	if err != nil || first != again {
		t.Fatalf("unstable personal workspace: %q %v", again, err)
	}

	second, err := data.PersonalFolder("different agent")
	if err != nil || first == second {
		t.Fatalf("agents share a scratch folder: %q %v", second, err)
	}

	relative, err := filepath.Rel(base, first)
	if err != nil || strings.HasPrefix(relative, "..") ||
		filepath.Dir(relative) != personalChatDirectory || strings.Contains(relative, "legacy") {
		t.Fatalf("unsafe personal folder: %q %v", relative, err)
	}

	if runtime.GOOS != "windows" {
		for _, path := range []string{first, filepath.Dir(first)} {
			info, err := os.Stat(path)
			if err != nil || info.Mode().Perm() != 0700 {
				t.Fatalf("private folder permissions: %v", err)
			}
		}
	}

	if _, err := data.PersonalFolder(""); err == nil {
		t.Fatal("empty identity unexpectedly accepted")
	}
}

func TestPersonalFolderRejectsSymlinkEscape(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink privileges differ on Windows")
	}

	data, err := openDirectory(filepath.Join(t.TempDir(), "clawen"))
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()

	folder, err := data.PersonalFolder("agent")
	if err != nil {
		t.Fatal(err)
	}

	outside := t.TempDir()
	if err := os.Remove(folder); err != nil {
		t.Fatal(err)
	}

	if err := os.Symlink(outside, folder); err != nil {
		t.Fatal(err)
	}

	if _, err := data.PersonalFolder("agent"); err == nil {
		t.Fatal("symlinked agent folder accepted")
	}

	if err := os.Remove(folder); err != nil {
		t.Fatal(err)
	}

	root := filepath.Dir(folder)
	if err := os.Remove(root); err != nil {
		t.Fatal(err)
	}

	if err := os.Symlink(outside, root); err != nil {
		t.Fatal(err)
	}

	if _, err := data.PersonalFolder("agent"); err == nil {
		t.Fatal("symlinked scratch root accepted")
	}

	items, err := os.ReadDir(outside)
	if err != nil || len(items) != 0 {
		t.Fatalf("outside directory was modified: %v %v", items, err)
	}
}
