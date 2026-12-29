//go:build !linux

package workspaceedit

import "context"

func platformSupported() bool { return false }

func inspect(Scope, Proposal) (Review, error) {
	return Review{}, ErrUnsupported
}

func applyReviewed(context.Context, Review, Grant, ConsumeGrant) error {
	return ErrUnsupported
}
