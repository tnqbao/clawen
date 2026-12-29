package workspaceedit

import (
	"context"
	"errors"
	"testing"

	"golang.org/x/sys/unix"
)

func TestLinuxBatchRollsBackPartialExchange(t *testing.T) {
	scope, proposals, batch, grant := testBatch(t)
	items := make([]batchTarget, 0, len(batch.Files))
	defer func() {
		for _, item := range items {
			item.target.close()
		}
	}()
	for _, review := range batch.Files {
		tgr, err := openTarget(scope.RootPath, review.Path)
		if err != nil {
			t.Fatal(err)
		}
		stage, err := stageReplacement(tgr.parent, review)
		if err != nil {
			tgr.close()
			t.Fatal(err)
		}
		items = append(items, batchTarget{target: tgr, review: review, stage: stage})
	}
	failure := errors.New("injected failure")
	count := 0
	err := exchangeBatch(context.Background(), items, grant, func(tgr *target, stage stagedFile) error {
		count++
		if count == 2 {
			return failure
		}
		return unix.Renameat2(tgr.parent, stage.name, tgr.parent, tgr.name, unix.RENAME_EXCHANGE)
	})
	if !errors.Is(err, failure) {
		t.Fatal(err)
	}
	for _, proposal := range proposals {
		if batchTextAt(t, scope.RootPath, proposal.Path) != "original\n" {
			t.Fatal("partial exchange not rolled back")
		}
	}
	for _, item := range items {
		if _, err := entryIdentity(item.target.parent, item.stage.name); !errors.Is(err, unix.ENOENT) {
			t.Fatalf("staging slot left behind: %v", err)
		}
	}
}
