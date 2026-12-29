package workspaceedit

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsBatchRollsBackPartialWrite(t *testing.T) {
	scope, proposals, batch, grant := testBatch(t)
	items := make([]winBatchItem, 0, len(batch.Files))
	for _, review := range batch.Files {
		target, err := openWindowsTarget(scope.RootPath, review.Path, true)
		if err != nil {
			t.Fatal(err)
		}
		items = append(items, winBatchItem{target: target, review: review})
	}
	failure := errors.New("injected partial write")
	count := 0
	err := winCommit(context.Background(), items, grant, func(file *os.File, value string) error {
		count++
		if count == 2 {
			if err := winWrite(file, "partial invalid output"); err != nil {
				return err
			}
			return failure
		}
		return winWrite(file, value)
	})
	for _, item := range items {
		item.target.close()
	}
	if !errors.Is(err, failure) {
		t.Fatal(err)
	}
	for _, proposal := range proposals {
		if batchTextAt(t, scope.RootPath, proposal.Path) != "original\n" {
			t.Fatal("partial write not rolled back")
		}
	}
}

func TestWindowsRejectLinksAndPreserveSecurity(t *testing.T) {
	scope, _, batch, grant := testBatch(t)
	ctx := context.Background()
	if _, err := PrepareBatch(ctx, scope, []Proposal{{Path: "a.txt", Replacement: "x"}, {Path: "A.TXT", Replacement: "y"}}); !errors.Is(err, ErrBatch) {
		t.Fatalf("case alias accepted: %v", err)
	}
	original := filepath.Join(scope.RootPath, "a.txt")
	linked := filepath.Join(scope.RootPath, "link.txt")
	if err := os.Link(original, linked); err != nil {
		t.Fatal(err)
	}
	if _, err := PrepareBatch(ctx, scope, []Proposal{{Path: "link.txt", Replacement: "x"}}); err == nil {
		t.Fatal("hard link allowed")
	}
	if err := os.Remove(linked); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(original, linked); err == nil {
		if _, err := PrepareBatch(ctx, scope, []Proposal{{Path: "link.txt", Replacement: "x"}}); err == nil {
			t.Fatal("symlink allowed")
		}
		if err := os.Remove(linked); err != nil {
			t.Fatal(err)
		}
	}
	if err := ApplyBatch(ctx, scope, batch, grant, func(context.Context, Grant) error { return nil }); err != nil {
		t.Fatal(err)
	}
	handle, err := openWindowsTarget(scope.RootPath, "a.txt", false)
	if err != nil {
		t.Fatal(err)
	}
	defer handle.close()
	info, err := windowsInfo(windows.Handle(handle.file.Fd()))
	if err != nil {
		t.Fatal(err)
	}
	identity, err := windowsIdentity(windows.Handle(handle.file.Fd()), info)
	if err != nil || identity != batch.Files[0].FileIdentity {
		t.Fatalf("ACL or identity changed: %v", err)
	}
}
