/*
Package workspaceedit implements narrowly scoped, user-reviewed replacement of
an existing text file in a registered project. It never invokes a provider or
shell and does not grant providers write access.
*/
package workspaceedit

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	MaxTextBytes = 64 * 1024
	maxPathBytes = 512
	maxIDBytes   = 128
)

var (
	ErrUnsupported      = errors.New("reviewed workspace edits are unavailable on this platform or filesystem")
	ErrScope            = errors.New("invalid registered workspace edit scope")
	ErrPath             = errors.New("workspace edit target is not an allowed relative project file")
	ErrText             = errors.New("workspace edit requires bounded UTF-8 text")
	ErrNoChange         = errors.New("workspace edit does not change the file")
	ErrConflict         = errors.New("workspace or file changed since review; request a new review")
	ErrApproval         = errors.New("matching unexpired workspace edit approval required")
	ErrRecoveryRequired = errors.New("workspace edit recovery required; do not retry automatically")
)

// Scope is supplied only by the trusted application from its registered
// workspace/task/attempt records, never from provider output.
type Scope struct {
	WorkspaceID string
	AgentID     string
	TaskID      string
	AttemptID   string
	RootPath    string
}

// Proposal is the only part derived from untrusted model output. A review
// covers the complete old and new contents of a single existing file.
type Proposal struct {
	Path        string
	Replacement string
}

// Identity contains filesystem identity and metadata bound into the approval.
type Identity struct {
	Device         uint64
	Inode          uint64
	Mode           uint32
	UID            uint32
	GID            uint32
	SecuritySHA256 string `json:",omitempty"`
}

// Review is persistable. Apply re-derives its hash rather than trusting fields
// restored from a UI/session. Before and After are exact UTF-8 text, suitable
// for rendering an escaped, non-truncated diff in a review UI.
type Review struct {
	Scope          Scope
	Path           string
	Before         string
	After          string
	BeforeSHA256   string
	RootIdentity   Identity
	ParentIdentity Identity
	FileIdentity   Identity
	ChangeHash     string
}

// Grant is metadata from an approved, durable application record; an
// arbitrary Grant value alone never authorizes an edit.
type Grant struct {
	ID            string
	WorkspaceID   string
	AgentID       string
	TaskID        string
	AttemptID     string
	CanonicalRoot string
	ChangeHash    string
	ExpiresAt     time.Time
}

// ConsumeGrant checks the actual durable approved record and atomically
// consumes it once. The implementation must compare every field, including
// expiration, and reject unapproved/revoked/consumed grants. The application
// must not supply a provider-controlled callback.
type ConsumeGrant func(context.Context, Grant) error

// Supported identifies platforms with a fail-closed native implementation.
// A particular filesystem can still reject required primitives.
func Supported() bool { return platformSupported() }

// Prepare reads without mutating the workspace. Review content is limited to
// one existing regular text file, with no symlink or hidden-path traversal.
func Prepare(ctx context.Context, scope Scope, proposal Proposal) (Review, error) {
	if !Supported() {
		return Review{}, ErrUnsupported
	}
	if err := ctx.Err(); err != nil {
		return Review{}, err
	}
	if err := validateScope(scope); err != nil {
		return Review{}, err
	}
	if err := validatePath(proposal.Path); err != nil {
		return Review{}, err
	}
	if !validText(proposal.Replacement) {
		return Review{}, ErrText
	}

	review, err := inspect(scope, proposal)
	if err != nil {
		return Review{}, err
	}
	if review.Before == review.After {
		return Review{}, ErrNoChange
	}

	review.BeforeSHA256 = hashString(review.Before)
	review.ChangeHash = reviewHash(review)
	return review, nil
}

// Writes share a conservative process-wide lock; no provider IO is performed
// under the lock. It also serializes attempts targeting the same workspace.
var writeSlot = make(chan struct{}, 1)

// Apply validates the immutable scope, exact proposal and current preimage,
// consumes the approval, and applies the reviewed replacement at most once.
// A consumed grant stays consumed even if the operation subsequently fails;
// a new review and approval is then required.
func Apply(ctx context.Context, scope Scope, review Review, grant Grant, consume ConsumeGrant) error {
	if !Supported() {
		return ErrUnsupported
	}
	if err := validateApply(scope, review, grant, consume, time.Now()); err != nil {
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
	if err := validateApply(scope, review, grant, consume, time.Now()); err != nil {
		return err
	}

	return applyReviewed(ctx, review, grant, consume)
}

// ValidateReview verifies the complete immutable review without reading files.
// Prepare and Apply still recheck live filesystem identity and bytes.
func ValidateReview(scope Scope, review Review) error {
	if err := validateScope(scope); err != nil {
		return err
	}
	if review.Scope != scope {
		return ErrScope
	}
	if err := validatePath(review.Path); err != nil {
		return err
	}
	if !validText(review.Before) || !validText(review.After) {
		return ErrText
	}
	if review.Before == review.After {
		return ErrNoChange
	}
	if review.BeforeSHA256 != hashString(review.Before) || review.ChangeHash != reviewHash(review) {
		return ErrConflict
	}

	return nil
}

func validateApply(scope Scope, review Review, grant Grant, consume ConsumeGrant, now time.Time) error {
	if err := ValidateReview(scope, review); err != nil {
		return err
	}

	if consume == nil || !validID(grant.ID) || grant.WorkspaceID != scope.WorkspaceID ||
		grant.AgentID != scope.AgentID || grant.TaskID != scope.TaskID || grant.AttemptID != scope.AttemptID ||
		grant.CanonicalRoot != scope.RootPath || grant.ChangeHash != review.ChangeHash || !now.Before(grant.ExpiresAt) {
		return ErrApproval
	}
	return nil
}

func validateScope(scope Scope) error {
	if !validID(scope.WorkspaceID) || !validID(scope.AgentID) || !validID(scope.TaskID) || !validID(scope.AttemptID) {
		return ErrScope
	}
	root := scope.RootPath
	if len(root) > 4096 || !filepath.IsAbs(root) || root != filepath.Clean(root) || !utf8.ValidString(root) || strings.ContainsRune(root, 0) {
		return ErrScope
	}

	// Do not permit a home directory, its ancestors, or the volume root as
	// an editable project. It must be a specifically registered directory.
	if filepath.Dir(root) == root {
		return ErrScope
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return ErrScope
	}
	if relative, err := filepath.Rel(root, home); err != nil || relative == "." || (relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))) {
		return ErrScope
	}
	for _, part := range strings.Split(root, string(filepath.Separator)) {
		if part != "" && protectedPart(part) {
			return ErrScope
		}
	}
	return nil
}

func validID(value string) bool {
	return value != "" && len(value) <= maxIDBytes && strings.TrimSpace(value) == value && !strings.ContainsAny(value, "\r\n\t") && validText(value)
}

func validatePath(value string) error {
	if value == "" || len(value) > maxPathBytes || !utf8.ValidString(value) ||
		strings.ContainsAny(value, "\\:\x00\r\n\t") || filepath.IsAbs(value) {
		return ErrPath
	}
	for _, part := range strings.Split(value, "/") {
		if part == "" || protectedPart(part) || strings.TrimSpace(part) != part || strings.HasSuffix(part, ".") || strings.ContainsAny(part, "<>\"|?*") || reservedDOSName(part) {
			return ErrPath
		}
	}
	return nil
}

// DOS aliases do not identify regular project files (even with an extension).
func reservedDOSName(part string) bool {
	name := strings.ToUpper(strings.SplitN(part, ".", 2)[0])
	switch name {
	case "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$":
		return true
	}
	for _, prefix := range []string{"COM", "LPT"} {
		if strings.HasPrefix(name, prefix) && strings.Contains("123456789¹²³", strings.TrimPrefix(name, prefix)) && len([]rune(strings.TrimPrefix(name, prefix))) == 1 {
			return true
		}
	}
	return false
}

func protectedPart(part string) bool {
	name := strings.ToLower(part)
	if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "id_rsa") ||
		strings.HasPrefix(name, "id_ed25519") || strings.HasPrefix(name, "secret") ||
		strings.HasPrefix(name, "credential") || strings.HasPrefix(name, "password") ||
		strings.HasPrefix(name, "private_key") || strings.HasPrefix(name, "api_key") ||
		name == "auth.json" || name == "token.json" || name == "tokens.json" {
		return true
	}
	for _, suffix := range []string{".key", ".pem", ".p12", ".pfx", ".kdbx"} {
		if strings.HasSuffix(name, suffix) {
			return true
		}
	}
	return false
}

func validText(value string) bool {
	if len(value) > MaxTextBytes || !utf8.ValidString(value) {
		return false
	}
	for _, r := range value {
		if (r < 32 && r != '\t' && r != '\n' && r != '\r') || (r >= 127 && r <= 159) || (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069) {
			return false
		}
	}
	return true
}

func hashString(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func reviewHash(review Review) string {
	review.ChangeHash = ""
	// All fields have an unambiguous deterministic encoding, no maps.
	data, err := json.Marshal(review)
	if err != nil {
		panic(fmt.Sprintf("invalid workspace review encoding: %v", err))
	}
	return hashString(string(data))
}
