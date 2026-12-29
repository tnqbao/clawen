//go:build linux || windows

package workspaceedit

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func testBatch(t *testing.T) (Scope, []Proposal, BatchReview, Grant) {
	t.Helper()
	scope := Scope{RootPath: t.TempDir(), WorkspaceID: "workspace", AgentID: "agent", TaskID: "task", AttemptID: "attempt"}
	if err := os.Mkdir(filepath.Join(scope.RootPath, "nested"), 0700); err != nil {
		t.Fatal(err)
	}
	proposals := []Proposal{{Path: "a.txt", Replacement: "approved A\n"}, {Path: "nested/b.txt", Replacement: "approved B\r\n"}}
	for _, proposal := range proposals {
		if err := os.WriteFile(filepath.Join(scope.RootPath, filepath.FromSlash(proposal.Path)), []byte("original\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	batch, err := PrepareBatch(context.Background(), scope, proposals)
	if err != nil {
		t.Fatal(err)
	}
	grant := Grant{ID: "grant", WorkspaceID: scope.WorkspaceID, AgentID: scope.AgentID, TaskID: scope.TaskID, AttemptID: scope.AttemptID, CanonicalRoot: scope.RootPath, ChangeHash: batch.ChangeHash, ExpiresAt: time.Now().Add(time.Minute)}
	return scope, proposals, batch, grant
}

func batchTextAt(t *testing.T, root, path string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(path)))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestBatchReviewExactApply(t *testing.T) {
	ctx := context.Background()
	scope, proposals, batch, grant := testBatch(t)
	count := 0
	consume := func(context.Context, Grant) error { count++; return nil }
	if batch.Files[0].BeforeSHA256 != SHA256("original\n") || batch.Files[1].After != proposals[1].Replacement {
		t.Fatal("review did not preserve exact bytes")
	}
	if err := ApplyBatch(ctx, scope, batch, grant, consume); err != nil {
		t.Fatal(err)
	}
	for _, proposal := range proposals {
		if got := batchTextAt(t, scope.RootPath, proposal.Path); got != proposal.Replacement {
			t.Fatalf("apply %s: %q", proposal.Path, got)
		}
	}
	if count != 1 {
		t.Fatal("must consume exactly once")
	}
	if err := ApplyBatch(ctx, scope, batch, grant, consume); !errors.Is(err, ErrConflict) {
		t.Fatalf("replay accepted: %v", err)
	}
	if count != 1 {
		t.Fatal("replay consumed")
	}
}

func TestBatchStaleAndTamperingNeverWrite(t *testing.T) {
	ctx := context.Background()
	scope, proposals, batch, grant := testBatch(t)
	consume := func(context.Context, Grant) error { t.Fatal("stale review consumed"); return nil }
	changed := batch
	changed.Files = append([]Review{}, batch.Files...)
	changed.Files[1].After = "tampered"
	if err := ApplyBatch(ctx, scope, changed, grant, consume); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(scope.RootPath, "nested", "b.txt"), []byte("external"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := ApplyBatch(ctx, scope, batch, grant, consume); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
	if batchTextAt(t, scope.RootPath, proposals[0].Path) != "original\n" || batchTextAt(t, scope.RootPath, proposals[1].Path) != "external" {
		t.Fatal("partial or stale edit applied")
	}
}

func TestBatchRejectUnsupportedTargets(t *testing.T) {
	scope, proposals, _, _ := testBatch(t)
	ctx := context.Background()
	for _, path := range []string{"../escape.txt", ".env", "secret.txt", "AUX.txt", "nested/b.txt.", "a.txt:stream", "missing.txt", "nested"} {
		_, err := PrepareBatch(ctx, scope, []Proposal{{Path: path, Replacement: "x"}})
		if err == nil {
			t.Fatalf("unsafe target accepted: %s", path)
		}
	}
	if _, err := PrepareBatch(ctx, scope, []Proposal{proposals[0], proposals[0]}); !errors.Is(err, ErrBatch) {
		t.Fatal(err)
	}
	if _, err := PrepareBatch(ctx, scope, make([]Proposal, MaxFiles+1)); !errors.Is(err, ErrBatch) {
		t.Fatal(err)
	}
	if _, err := PrepareBatch(ctx, scope, []Proposal{{Path: "a.txt", Replacement: "original\n"}}); !errors.Is(err, ErrNoChange) {
		t.Fatal(err)
	}
}
