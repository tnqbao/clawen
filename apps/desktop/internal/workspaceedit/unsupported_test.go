//go:build !linux && !windows

package workspaceedit

import (
	"context"
	"errors"
	"testing"
)

func TestUnsupportedPlatformNeverWrites(t *testing.T) {
	if Supported() {
		t.Fatal("unverified platform must not advertise workspace writes")
	}
	if _, err := Prepare(context.Background(), Scope{}, Proposal{}); !errors.Is(err, ErrUnsupported) {
		t.Fatal(err)
	}
	if err := Apply(context.Background(), Scope{}, Review{}, Grant{}, func(context.Context, Grant) error {
		t.Fatal("unsupported platform must not consume grant")
		return nil
	}); !errors.Is(err, ErrUnsupported) {
		t.Fatal(err)
	}
}
