package workspaceedit

import (
	"context"
	"fmt"

	"golang.org/x/sys/unix"
)

type batchTarget struct {
	target         *target
	review         Review
	stage          stagedFile
	swapped        bool
	displaced      Identity
	displacedKnown bool
}

func applyBatchReviewed(ctx context.Context, batch BatchReview, grant Grant, consume ConsumeGrant) error {
	targets := make([]batchTarget, 0, len(batch.Files))
	defer func() {
		for i := range targets {
			targets[i].target.close()
		}
	}()

	for _, review := range batch.Files {
		t, err := openTarget(review.Scope.RootPath, review.Path)
		if err != nil {
			return err
		}
		targets = append(targets, batchTarget{target: t, review: review})
	}
	if err := verifyBatchPreimages(targets); err != nil {
		return err
	}
	if err := checkBatchContext(ctx, grant); err != nil {
		return err
	}
	if err := consume(ctx, grant); err != nil {
		return fmt.Errorf("%w: %v", ErrApproval, err)
	}
	if err := checkBatchContext(ctx, grant); err != nil {
		return err
	}
	if err := verifyBatchPreimages(targets); err != nil {
		return err
	}

	// All preimages must match before any staging or target mutation. Keep
	// originals in private staging slots until every exchanged file verifies.
	for i := range targets {
		item := &targets[i]
		stage, err := stageReplacement(item.target.parent, item.review)
		if err != nil {
			return abortBatch(targets, err)
		}

		item.stage = stage
	}

	if err := verifyBatchPreimages(targets); err != nil {
		return abortBatch(targets, err)
	}
	return exchangeBatch(ctx, targets, grant, func(t *target, stage stagedFile) error {
		return syscallError(unix.Renameat2(t.parent, stage.name, t.parent, t.name, unix.RENAME_EXCHANGE))
	})
}

func verifyBatchPreimages(items []batchTarget) error {
	for _, item := range items {
		if err := verifyPreimage(item.target, item.review); err != nil {
			return err
		}
	}
	return nil
}

func exchangeBatch(ctx context.Context, items []batchTarget, grant Grant, exchange func(*target, stagedFile) error) error {
	for i := range items {
		item := &items[i]
		if err := checkBatchContext(ctx, grant); err != nil {
			return abortBatch(items, err)
		}
		if err := verifyPreimage(item.target, item.review); err != nil {
			return abortBatch(items, err)
		}
		if current, err := readTextAt(item.target.parent, item.stage.name); err != nil || current != item.stage.image {
			return abortBatch(items, ErrConflict)
		}

		if err := exchange(item.target, item.stage); err != nil {
			return abortBatch(items, err)
		}
		item.swapped = true
		entry, err := entryIdentity(item.target.parent, item.stage.name)
		if err != nil {
			return abortBatch(items, ErrConflict)
		}
		item.displaced, item.displacedKnown = entry, true
		if err := verifyExchanged(*item); err != nil {
			return abortBatch(items, err)
		}
		if err := unix.Fsync(item.target.parent); err != nil {
			return abortBatch(items, err)
		}
	}

	// Recheck all files and backups before cleanup; never erase originals
	// until every replacement is durable and still matches exactly.
	for _, item := range items {
		if err := verifyExchanged(item); err != nil {
			return abortBatch(items, err)
		}
	}

	// At this commit point files are all replaced. Failure to remove/sync a
	// backup is reported as recovery required, never replayed automatically.
	for _, item := range items {
		if err := unlinkOwned(item.target.parent, item.stage.name, item.review.FileIdentity); err != nil {
			return recoveryError(item.stage.name)
		}
		if err := unix.Fsync(item.target.parent); err != nil {
			return recoveryError(item.stage.name)
		}
	}

	return nil
}

func verifyExchanged(item batchTarget) error {
	t := item.target
	original, err := readTextAt(t.parent, item.stage.name)
	if err != nil || original.identity != item.review.FileIdentity || original.text != item.review.Before {
		return ErrConflict
	}

	current, err := readTextAt(t.parent, t.name)
	if err != nil || current != item.stage.image || t.verify(item.review.Scope.RootPath) != nil {
		return ErrConflict
	}
	return nil
}

func abortBatch(items []batchTarget, cause error) error {
	var recovery error
	for i := len(items) - 1; i >= 0; i-- {
		item := &items[i]
		if item.stage.name == "" {
			continue
		}
		if item.swapped && (!item.displacedKnown || !rollback(item.target, item.stage, item.displaced)) {
			// Keep displaced original on ambiguous rollback.
			recovery = recoveryError(item.stage.name)
			continue
		}
		if err := unlinkOwned(item.target.parent, item.stage.name, item.stage.image.identity); err != nil {
			recovery = recoveryError(item.stage.name)
			continue
		}
		if err := unix.Fsync(item.target.parent); err != nil {
			recovery = recoveryError(item.stage.name)
		}
	}

	if recovery != nil {
		return recovery
	}
	return cause
}
