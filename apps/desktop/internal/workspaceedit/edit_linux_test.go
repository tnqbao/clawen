package workspaceedit

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

const targetPath = "src/example.go"
const oldText = "package example\n"
const newText = "package example\n\n// reviewed\n"

func makeFixture(t *testing.T) Scope {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "src"), 0700); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(root, targetPath), oldText)
	return Scope{WorkspaceID: "workspace", AgentID: "agent", TaskID: "task", AttemptID: "attempt", RootPath: root}
}

func writeFile(t *testing.T, filename, content string) {
	t.Helper()
	if err := os.WriteFile(filename, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func textAt(t *testing.T, filename string) string {
	t.Helper()
	b, err := os.ReadFile(filename)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func prepare(t *testing.T, scope Scope) Review {
	t.Helper()
	review, err := Prepare(context.Background(), scope, Proposal{Path: targetPath, Replacement: newText})
	if errors.Is(err, ErrUnsupported) {
		t.Skip("required local filesystem primitives unavailable")
	}
	if err != nil {
		t.Fatal(err)
	}
	return review
}

func grantFor(review Review) Grant {
	return Grant{
		ID: "approval", WorkspaceID: review.Scope.WorkspaceID, AgentID: review.Scope.AgentID,
		TaskID: review.Scope.TaskID, AttemptID: review.Scope.AttemptID,
		CanonicalRoot: review.Scope.RootPath, ChangeHash: review.ChangeHash,
		ExpiresAt: time.Now().Add(time.Minute),
	}
}

func assertNoStage(t *testing.T, dir string) {
	t.Helper()
	items, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if strings.HasPrefix(item.Name(), ".clawen-edit-") {
			t.Fatalf("unexpected staging file %s", item.Name())
		}
	}
}

func TestReviewedReplacement(t *testing.T) {
	scope := makeFixture(t)
	filename := filepath.Join(scope.RootPath, targetPath)
	if err := os.Chmod(filename, 0750); err != nil {
		t.Fatal(err)
	}
	review := prepare(t, scope)
	if review.Before != oldText || review.After != newText || len(review.ChangeHash) != 64 ||
		review.BeforeSHA256 != hashString(oldText) || textAt(t, filename) != oldText {
		t.Fatal("review did not capture exact immutable old/new contents")
	}
	encoded, err := json.Marshal(review)
	if err != nil {
		t.Fatal(err)
	}
	var restored Review
	if err := json.Unmarshal(encoded, &restored); err != nil {
		t.Fatal(err)
	}
	if restored != review {
		t.Fatal("review changed")
	}

	grant := grantFor(review)
	var consumed int
	consume := func(_ context.Context, actual Grant) error {
		if actual != grant || consumed != 0 {
			return ErrApproval
		}
		consumed++
		return nil
	}
	if err := Apply(context.Background(), scope, restored, grant, consume); err != nil {
		t.Fatal(err)
	}
	if got := textAt(t, filename); got != newText || consumed != 1 {
		t.Fatalf("unexpected result: %q, approvals consumed %d", got, consumed)
	}
	stat, err := os.Stat(filename)
	if err != nil || stat.Mode().Perm() != 0750 {
		t.Fatalf("mode not preserved: %v, %v", stat, err)
	}
	if err := Apply(context.Background(), scope, restored, grant, consume); err == nil || consumed != 1 {
		t.Fatal("approval replay succeeded")
	}
	assertNoStage(t, filepath.Dir(filename))
}

func TestApprovalDenialAndTampering(t *testing.T) {
	scope := makeFixture(t)
	review := prepare(t, scope)
	grant := grantFor(review)
	calls := 0
	consume := func(context.Context, Grant) error {
		calls++
		return errors.New("revoked or consumed")
	}
	for name, modify := range map[string]func(*Scope, *Review, *Grant){
		"wrong workspace":       func(s *Scope, _ *Review, _ *Grant) { s.WorkspaceID = "another" },
		"wrong agent":           func(_ *Scope, _ *Review, g *Grant) { g.AgentID = "another" },
		"wrong attempt":         func(_ *Scope, _ *Review, g *Grant) { g.AttemptID = "another" },
		"wrong task":            func(_ *Scope, _ *Review, g *Grant) { g.TaskID = "another" },
		"wrong canonical root":  func(_ *Scope, _ *Review, g *Grant) { g.CanonicalRoot = "/" },
		"expired":               func(_ *Scope, _ *Review, g *Grant) { g.ExpiresAt = time.Now().Add(-time.Minute) },
		"wrong hash":            func(_ *Scope, _ *Review, g *Grant) { g.ChangeHash = hashString("other") },
		"tampered replacement":  func(_ *Scope, r *Review, _ *Grant) { r.After = "modified" },
		"tampered preimage":     func(_ *Scope, r *Review, _ *Grant) { r.Before = "modified" },
		"tampered path":         func(_ *Scope, r *Review, _ *Grant) { r.Path = "src/other.go" },
		"tampered root inode":   func(_ *Scope, r *Review, _ *Grant) { r.RootIdentity.Inode++ },
		"tampered parent inode": func(_ *Scope, r *Review, _ *Grant) { r.ParentIdentity.Inode++ },
		"personal":              func(s *Scope, _ *Review, _ *Grant) { s.WorkspaceID = "" },
	} {
		t.Run(name, func(t *testing.T) {
			s, r, g := scope, review, grant
			modify(&s, &r, &g)
			if err := Apply(context.Background(), s, r, g, consume); err == nil {
				t.Fatal("invalid approval accepted")
			}
			if calls != 0 {
				t.Fatal("invalid metadata reached consume")
			}
		})
	}

	if err := Apply(context.Background(), scope, review, grant, nil); !errors.Is(err, ErrApproval) {
		t.Fatalf("nil authority accepted: %v", err)
	}
	if err := Apply(context.Background(), scope, review, grant, consume); !errors.Is(err, ErrApproval) || calls != 1 {
		t.Fatalf("denied durable grant accepted: %v, calls %d", err, calls)
	}
	if got := textAt(t, filepath.Join(scope.RootPath, targetPath)); got != oldText {
		t.Fatal("denied grant caused mutation")
	}
	assertNoStage(t, filepath.Join(scope.RootPath, "src"))
}

func TestConflictBeforeConsume(t *testing.T) {
	scope := makeFixture(t)
	review := prepare(t, scope)
	writeFile(t, filepath.Join(scope.RootPath, targetPath), "concurrent edit")
	err := Apply(context.Background(), scope, review, grantFor(review), func(context.Context, Grant) error {
		t.Fatal("conflicting preimage must not consume grant")
		return nil
	})
	if !errors.Is(err, ErrConflict) || textAt(t, filepath.Join(scope.RootPath, targetPath)) != "concurrent edit" {
		t.Fatalf("changed preimage not retained: %v", err)
	}
}

func TestConflictAfterConsume(t *testing.T) {
	scope := makeFixture(t)
	review := prepare(t, scope)
	calls := 0
	err := Apply(context.Background(), scope, review, grantFor(review), func(context.Context, Grant) error {
		calls++
		writeFile(t, filepath.Join(scope.RootPath, targetPath), "concurrent edit")
		return nil
	})
	if !errors.Is(err, ErrConflict) || calls != 1 || textAt(t, filepath.Join(scope.RootPath, targetPath)) != "concurrent edit" {
		t.Fatalf("post-approval conflict not retained: %v", err)
	}
	assertNoStage(t, filepath.Join(scope.RootPath, "src"))
}

func TestSymlinkAndMovedDirectoryAfterConsume(t *testing.T) {
	t.Run("file becomes symlink", func(t *testing.T) {
		scope := makeFixture(t)
		review := prepare(t, scope)
		outside := filepath.Join(t.TempDir(), "outside.go")
		writeFile(t, outside, "private")
		filename := filepath.Join(scope.RootPath, targetPath)
		err := Apply(context.Background(), scope, review, grantFor(review), func(context.Context, Grant) error {
			if err := os.Rename(filename, filename+".old"); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(outside, filename); err != nil {
				t.Fatal(err)
			}
			return nil
		})
		if !errors.Is(err, ErrConflict) || textAt(t, outside) != "private" {
			t.Fatalf("outside target not preserved: %v", err)
		}
		assertNoStage(t, filepath.Dir(filename))
	})

	t.Run("directory moved", func(t *testing.T) {
		scope := makeFixture(t)
		review := prepare(t, scope)
		moved := filepath.Join(t.TempDir(), "moved")
		err := Apply(context.Background(), scope, review, grantFor(review), func(context.Context, Grant) error {
			if err := os.Rename(filepath.Join(scope.RootPath, "src"), moved); err != nil {
				t.Fatal(err)
			}
			return nil
		})
		if !errors.Is(err, ErrConflict) || textAt(t, filepath.Join(moved, "example.go")) != oldText {
			t.Fatalf("moved directory was modified: %v", err)
		}
		assertNoStage(t, moved)
	})
}

func TestDeniedPathsAndText(t *testing.T) {
	scope := makeFixture(t)
	_ = prepare(t, scope)
	for _, name := range []string{"", ".", "..", "src/../example.go", "src//example.go", "/etc/passwd",
		"src/.git/config", ".env", "src/credentials.json", "src/id_rsa", "src/private.pem",
		"src/auth.json", "src/token.json", "D:/file", "src\\example.go", "src/a:stream",
		"src/ example.go", "src/\nexample.go"} {
		t.Run(name, func(t *testing.T) {
			if _, err := Prepare(context.Background(), scope, Proposal{Path: name, Replacement: newText}); !errors.Is(err, ErrPath) {
				t.Fatalf("path was not denied: %v", err)
			}
		})
	}

	for _, text := range []string{"binary\x00data", "\xff", strings.Repeat("x", MaxTextBytes+1), "\u202Eevil"} {
		if _, err := Prepare(context.Background(), scope, Proposal{Path: targetPath, Replacement: text}); !errors.Is(err, ErrText) {
			t.Fatalf("invalid text was not denied: %v", err)
		}
	}
	if _, err := Prepare(context.Background(), scope, Proposal{Path: targetPath, Replacement: oldText}); !errors.Is(err, ErrNoChange) {
		t.Fatalf("no-change proposal: %v", err)
	}
	if _, err := Prepare(context.Background(), scope, Proposal{Path: "src/new.go", Replacement: newText}); err == nil {
		t.Fatal("creating unreviewed files must be unsupported")
	}
}

func TestDeniedFileKinds(t *testing.T) {
	scope := makeFixture(t)
	_ = prepare(t, scope)
	root := scope.RootPath
	outside := t.TempDir()
	writeFile(t, filepath.Join(outside, "other.go"), "private")
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "other.go"), filepath.Join(root, "link.go")); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(filepath.Join(outside, "other.go"), filepath.Join(root, "hard.go")); err != nil {
		t.Fatal(err)
	}
	if err := unix.Mkfifo(filepath.Join(root, "pipe"), 0600); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(root, "binary.bin"), "abc\x00def")
	writeFile(t, filepath.Join(root, "huge.txt"), strings.Repeat("x", MaxTextBytes+1))
	for _, name := range []string{"src", "link/other.go", "link.go", "hard.go", "pipe", "binary.bin", "huge.txt"} {
		t.Run(name, func(t *testing.T) {
			if _, err := Prepare(context.Background(), scope, Proposal{Path: name, Replacement: newText}); err == nil {
				t.Fatal("unsafe file accepted")
			}
		})
	}
	if err := os.Symlink(root, filepath.Join(outside, "linked-project")); err != nil {
		t.Fatal(err)
	}
	scope.RootPath = filepath.Join(outside, "linked-project")
	if _, err := Prepare(context.Background(), scope, Proposal{Path: targetPath, Replacement: newText}); err == nil {
		t.Fatal("symlink workspace root accepted")
	}
}

func TestExtendedAttributesDenied(t *testing.T) {
	scope := makeFixture(t)
	_ = prepare(t, scope)
	filename := filepath.Join(scope.RootPath, targetPath)
	if err := unix.Setxattr(filename, "user.review-test", []byte("metadata"), 0); err != nil {
		t.Skipf("xattr unavailable: %v", err)
	}
	if _, err := Prepare(context.Background(), scope, Proposal{Path: targetPath, Replacement: newText}); !errors.Is(err, ErrPath) {
		t.Fatalf("metadata-losing replace accepted: %v", err)
	}
}

func TestConcurrentApplies(t *testing.T) {
	scope := makeFixture(t)
	review := prepare(t, scope)
	var consumed atomic.Int32
	var successes atomic.Int32
	var wg sync.WaitGroup
	consume := func(context.Context, Grant) error {
		if consumed.Add(1) > 1 {
			return ErrApproval
		}
		return nil
	}
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := Apply(context.Background(), scope, review, grantFor(review), consume); err == nil {
				successes.Add(1)
			}
		}()
	}
	wg.Wait()
	if successes.Load() != 1 || consumed.Load() != 1 ||
		textAt(t, filepath.Join(scope.RootPath, targetPath)) != newText {
		t.Fatalf("concurrent apply success=%d consumed=%d", successes.Load(), consumed.Load())
	}
}

func TestRollbackPreservesDisplacedFile(t *testing.T) {
	scope := makeFixture(t)
	review := prepare(t, scope)
	target, err := openTarget(scope.RootPath, targetPath)
	if err != nil {
		t.Fatal(err)
	}
	defer target.close()

	stage, err := stageReplacement(target.parent, review)
	if err != nil {
		t.Fatal(err)
	}
	if err := unix.Renameat2(target.parent, stage.name, target.parent, target.name, unix.RENAME_EXCHANGE); err != nil {
		t.Fatal(err)
	}
	if !rollback(target, stage, review.FileIdentity) {
		t.Fatal("could not restore exact displaced original")
	}
	if textAt(t, filepath.Join(scope.RootPath, targetPath)) != oldText {
		t.Fatal("rollback did not restore old bytes")
	}
	if err := unlinkOwned(target.parent, stage.name, stage.image.identity); err != nil {
		t.Fatal(err)
	}
	assertNoStage(t, filepath.Join(scope.RootPath, "src"))
}

func TestRollbackDoesNotOverwriteLaterEdit(t *testing.T) {
	scope := makeFixture(t)
	review := prepare(t, scope)
	target, err := openTarget(scope.RootPath, targetPath)
	if err != nil {
		t.Fatal(err)
	}
	defer target.close()

	stage, err := stageReplacement(target.parent, review)
	if err != nil {
		t.Fatal(err)
	}
	if err := unix.Renameat2(target.parent, stage.name, target.parent, target.name, unix.RENAME_EXCHANGE); err != nil {
		t.Fatal(err)
	}
	filename := filepath.Join(scope.RootPath, targetPath)
	writeFile(t, filename, "concurrent user edit")
	if rollback(target, stage, review.FileIdentity) {
		t.Fatal("rollback overwrote a later change")
	}
	if textAt(t, filename) != "concurrent user edit" ||
		textAt(t, filepath.Join(filepath.Dir(filename), stage.name)) != oldText {
		t.Fatal("later edit or recovery copy lost")
	}
}

func TestScopeCannotBeHomeOrRoot(t *testing.T) {
	scope := makeFixture(t)
	_ = prepare(t, scope)
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	for _, root := range []string{"/", home, filepath.Dir(home), "relative"} {
		scope.RootPath = root
		if _, err := Prepare(context.Background(), scope, Proposal{Path: targetPath, Replacement: newText}); !errors.Is(err, ErrScope) {
			t.Fatalf("unsafe scope %s accepted: %v", root, err)
		}
	}
}
