//go:build !linux && !windows

package workspaceedit

import "context"

func platformSupported() bool { return false }

func inspect(Scope, Proposal) (Review, error) {
	return Review{}, ErrUnsupported
}

func applyReviewed(context.Context, Review, Grant, ConsumeGrant) error {
	return ErrUnsupported
}

func applyBatchReviewed(context.Context, BatchReview, Grant, ConsumeGrant) error {
	return ErrUnsupported
}
