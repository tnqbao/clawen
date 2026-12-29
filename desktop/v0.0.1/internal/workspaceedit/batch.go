package workspaceedit

import (
	"context"
	"encoding/json"
	"errors"
	"runtime"
	"strings"
	"time"
)

const (
	MaxFiles          = 8
	MaxBatchTextBytes = 256 * 1024
	batchVersion      = 1
)

var ErrBatch = errors.New("workspace edit requires one to eight distinct files within the review size limit")

// BatchReview binds an ordered file set to one grant. Version zero is used
// only for decoding the existing single-file durable review format.
type BatchReview struct {
	Version    int
	Files      []Review
	ChangeHash string
}

func LegacyBatch(review Review) BatchReview {
	return BatchReview{Files: []Review{review}, ChangeHash: review.ChangeHash}
}

func batchHash(batch BatchReview) string {
	batch.ChangeHash = ""
	data, _ := json.Marshal(batch)
	return hashString(string(data))
}

func PrepareBatch(ctx context.Context, scope Scope, proposals []Proposal) (BatchReview, error) {
	if len(proposals) == 0 || len(proposals) > MaxFiles {
		return BatchReview{}, ErrBatch
	}

	batch := BatchReview{Version: batchVersion, Files: make([]Review, 0, len(proposals))}
	for _, proposal := range proposals {
		review, err := Prepare(ctx, scope, proposal)
		if err != nil {
			return BatchReview{}, err
		}

		batch.Files = append(batch.Files, review)
	}

	batch.ChangeHash = batchHash(batch)
	if err := ValidateBatch(scope, batch); err != nil {
		return BatchReview{}, err
	}

	return batch, nil
}

func ValidateBatch(scope Scope, batch BatchReview) error {
	if len(batch.Files) == 0 || len(batch.Files) > MaxFiles {
		return ErrBatch
	}

	switch batch.Version {
	case 0:
		if len(batch.Files) != 1 || batch.ChangeHash != batch.Files[0].ChangeHash {
			return ErrConflict
		}
	case batchVersion:
		if batch.ChangeHash != batchHash(batch) {
			return ErrConflict
		}
	default:
		return ErrConflict
	}

	total := 0
	for i, review := range batch.Files {
		if err := ValidateReview(scope, review); err != nil {
			return err
		}

		total += len(review.Before) + len(review.After)
		if total > MaxBatchTextBytes {
			return ErrBatch
		}

		for _, other := range batch.Files[:i] {
			samePath := review.Path == other.Path || (runtime.GOOS == "windows" && strings.EqualFold(review.Path, other.Path))
			sameFile := review.FileIdentity.Device == other.FileIdentity.Device && review.FileIdentity.Inode == other.FileIdentity.Inode
			if samePath || sameFile {
				return ErrBatch
			}
		}
	}

	return nil
}

func ApplyBatch(ctx context.Context, scope Scope, batch BatchReview, grant Grant, consume ConsumeGrant) error {
	if !Supported() {
		return ErrUnsupported
	}

	if err := validateBatchGrant(scope, batch, grant, consume); err != nil {
		return err
	}

	select {
	case writeSlot <- struct{}{}:
		defer func() { <-writeSlot }()
	case <-ctx.Done():
		return ctx.Err()
	}

	if err := ctx.Err(); err != nil {
		return err
	}

	if err := validateBatchGrant(scope, batch, grant, consume); err != nil {
		return err
	}

	return applyBatchReviewed(ctx, batch, grant, consume)
}

func validateBatchGrant(scope Scope, batch BatchReview, grant Grant, consume ConsumeGrant) error {
	if err := ValidateBatch(scope, batch); err != nil {
		return err
	}

	if consume == nil || !validID(grant.ID) || grant.WorkspaceID != scope.WorkspaceID ||
		grant.AgentID != scope.AgentID || grant.TaskID != scope.TaskID || grant.AttemptID != scope.AttemptID ||
		grant.CanonicalRoot != scope.RootPath || grant.ChangeHash != batch.ChangeHash || !time.Now().Before(grant.ExpiresAt) {
		return ErrApproval
	}

	return nil
}

func SHA256(text string) string { return hashString(text) }

func checkBatchContext(ctx context.Context, grant Grant) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !time.Now().Before(grant.ExpiresAt) {
		return ErrApproval
	}
	return nil
}
