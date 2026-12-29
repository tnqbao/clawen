package workspaceedit

import (
	"context"
	"fmt"
	"io"
	"os"

	"golang.org/x/sys/windows"
)

type winBatchItem struct {
	target  *windowsTarget
	review  Review
	touched bool
}

func winVerify(item winBatchItem, expected string) error {
	image, err := windowsRead(item.target.file)
	if err != nil || image.identity != item.review.FileIdentity || image.text != expected ||
		item.target.root != item.review.RootIdentity || item.target.parent != item.review.ParentIdentity {
		return ErrConflict
	}

	// ACL changes need not involve data sharing. Recheck held directories.
	root, err := winDirectory(item.target.dirs[item.target.rootIndex], uint32(item.target.root.Device), true)
	if err != nil || root != item.review.RootIdentity {
		return ErrConflict
	}
	parent, err := winDirectory(item.target.dirs[len(item.target.dirs)-1], uint32(item.target.parent.Device), true)
	if err != nil || parent != item.review.ParentIdentity {
		return ErrConflict
	}
	return nil
}

// In-place writes preserve the actual file's NTFS metadata and ACL. The
// durable review retains exact originals for crash recovery; across several
// files no OS-wide atomic transaction is claimed.
func winWrite(file *os.File, text string) error {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	n, err := file.WriteString(text)
	if err != nil {
		return err
	}
	if n != len(text) {
		return io.ErrShortWrite
	}
	if err := file.Truncate(int64(len(text))); err != nil {
		return err
	}
	return file.Sync()
}

func applyBatchReviewed(ctx context.Context, batch BatchReview, grant Grant, consume ConsumeGrant) error {
	items := make([]winBatchItem, 0, len(batch.Files))
	defer func() {
		for _, item := range items {
			item.target.close()
		}
	}()
	for _, review := range batch.Files {
		target, err := openWindowsTarget(review.Scope.RootPath, review.Path, true)
		if err != nil {
			return err
		}
		items = append(items, winBatchItem{target: target, review: review})
	}
	if err := winVerifyAll(items); err != nil {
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
	if err := winVerifyAll(items); err != nil {
		return err
	}
	return winCommit(ctx, items, grant, winWrite)
}

func winVerifyAll(items []winBatchItem) error {
	for _, item := range items {
		if err := winVerify(item, item.review.Before); err != nil {
			return err
		}
	}
	return nil
}

func winCommit(ctx context.Context, items []winBatchItem, grant Grant, write func(*os.File, string) error) error {
	for i := range items {
		item := &items[i]
		if err := checkBatchContext(ctx, grant); err != nil {
			return winRollback(items, err)
		}
		if err := winVerify(*item, item.review.Before); err != nil {
			return winRollback(items, err)
		}
		item.touched = true
		if err := write(item.target.file, item.review.After); err != nil {
			return winRollback(items, err)
		}
		if err := winVerify(*item, item.review.After); err != nil {
			return winRollback(items, err)
		}
	}

	for _, item := range items {
		if err := winVerify(item, item.review.After); err != nil {
			return winRollback(items, err)
		}
	}
	return nil
}

func winRollback(items []winBatchItem, cause error) error {
	failed := false
	for i := len(items) - 1; i >= 0; i-- {
		item := items[i]
		if !item.touched {
			continue
		}
		handle := windows.Handle(item.target.file.Fd())
		info, err := windowsInfo(handle)
		if err != nil || info.NumberOfLinks != 1 || info.FileAttributes&forbiddenFileAttrs != 0 {
			failed = true
			continue
		}
		identity, err := windowsIdentity(handle, info)
		if err != nil || identity != item.review.FileIdentity || winWrite(item.target.file, item.review.Before) != nil ||
			winVerify(item, item.review.Before) != nil {
			failed = true
		}
	}
	if failed {
		return ErrRecoveryRequired
	}
	return cause
}
