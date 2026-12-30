package workspaceedit

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const (
	dirFlags = unix.O_RDONLY | unix.O_DIRECTORY | unix.O_CLOEXEC
	noLinks  = unix.RESOLVE_NO_SYMLINKS | unix.RESOLVE_NO_MAGICLINKS
	confined = noLinks | unix.RESOLVE_BENEATH | unix.RESOLVE_NO_XDEV
)

type target struct {
	root           int
	parent         int
	parentPath     string
	name           string
	rootIdentity   Identity
	parentIdentity Identity
}

type preimage struct {
	identity Identity
	text     string
}

func platformSupported() bool { return true }

func inspect(scope Scope, proposal Proposal) (Review, error) {
	t, err := openTarget(scope.RootPath, proposal.Path)
	if err != nil {
		return Review{}, err
	}
	defer t.close()

	file, err := readTextAt(t.parent, t.name)
	if err != nil {
		return Review{}, err
	}
	if err := t.verify(scope.RootPath); err != nil {
		return Review{}, err
	}

	return Review{
		Scope: scope, Path: proposal.Path, Before: file.text, After: proposal.Replacement,
		RootIdentity: t.rootIdentity, ParentIdentity: t.parentIdentity, FileIdentity: file.identity,
	}, nil
}

func applyReviewed(ctx context.Context, review Review, grant Grant, consume ConsumeGrant) error {
	t, err := openTarget(review.Scope.RootPath, review.Path)
	if err != nil {
		return err
	}
	defer t.close()

	if err := verifyPreimage(t, review); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if !time.Now().Before(grant.ExpiresAt) {
		return ErrApproval
	}
	// Authorize before the first filesystem mutation, including staging.
	if err := consume(ctx, grant); err != nil {
		return fmt.Errorf("%w: %v", ErrApproval, err)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if !time.Now().Before(grant.ExpiresAt) {
		return ErrApproval
	}

	if err := verifyPreimage(t, review); err != nil {
		return err
	}

	stage, err := stageReplacement(t.parent, review)
	if err != nil {
		return err
	}
	// Do not delete a displaced original on failure or ambiguous rollback.
	removeStage := true
	defer func() {
		if removeStage {
			_ = unlinkOwned(t.parent, stage.name, stage.image.identity)
		}
	}()

	if err := verifyPreimage(t, review); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if !time.Now().Before(grant.ExpiresAt) {
		return ErrApproval
	}
	if current, err := readTextAt(t.parent, stage.name); err != nil || current != stage.image {
		return ErrConflict
	}

	// Atomically swap the complete replacement and the old file. The old file
	// remains in the private random staging slot until both images are verified.
	if err := unix.Renameat2(t.parent, stage.name, t.parent, t.name, unix.RENAME_EXCHANGE); err != nil {
		return syscallError(err)
	}
	removeStage = false

	displacedEntry, entryErr := entryIdentity(t.parent, stage.name)
	displaced, originalErr := readTextAt(t.parent, stage.name)
	replacement, newErr := readTextAt(t.parent, t.name)
	if entryErr != nil || originalErr != nil || newErr != nil || displaced.identity != review.FileIdentity ||
		displaced.text != review.Before || replacement != stage.image || t.verify(review.Scope.RootPath) != nil {
		if entryErr == nil && rollback(t, stage, displacedEntry) {
			removeStage = true
			return ErrConflict
		}
		return recoveryError(stage.name)
	}
	if err := unix.Fsync(t.parent); err != nil {
		if entryErr == nil && rollback(t, stage, displacedEntry) {
			removeStage = true
			return err
		}
		return recoveryError(stage.name)
	}
	if latest, err := readTextAt(t.parent, stage.name); err != nil || latest != displaced {
		if entryErr == nil && rollback(t, stage, displacedEntry) {
			removeStage = true
			return ErrConflict
		}
		return recoveryError(stage.name)
	}
	if err := unlinkOwned(t.parent, stage.name, review.FileIdentity); err != nil {
		return recoveryError(stage.name)
	}
	if err := unix.Fsync(t.parent); err != nil {
		// Replacement was already synced. Don't attempt to replay consumed
		// approval; the old entry's cleanup durability is uncertain.
		return recoveryError(stage.name)
	}
	return nil
}

func openTarget(rootPath, filePath string) (*target, error) {
	root, err := openRoot(rootPath)
	if err != nil {
		return nil, err
	}

	t := &target{root: root, parent: -1, parentPath: path.Dir(filePath), name: path.Base(filePath)}
	t.rootIdentity, err = directoryIdentity(root)
	if err == nil {
		t.parent, err = openDirAt(root, t.parentPath)
	}
	if err == nil {
		t.parentIdentity, err = directoryIdentity(t.parent)
	}
	if err != nil {
		t.close()
		return nil, err
	}
	return t, nil
}

func openRoot(rootPath string) (int, error) {
	base, err := unix.Open("/", dirFlags, 0)
	if err != nil {
		return -1, err
	}
	defer unix.Close(base)

	root, err := unix.Openat2(base, strings.TrimPrefix(rootPath, "/"), &unix.OpenHow{
		Flags: dirFlags, Resolve: noLinks | unix.RESOLVE_BENEATH,
	})
	if err != nil {
		return -1, syscallError(err)
	}

	var fs unix.Statfs_t
	if err := unix.Fstatfs(root, &fs); err != nil {
		unix.Close(root)
		return -1, err
	}
	switch fs.Type {
	case unix.EXT4_SUPER_MAGIC, unix.XFS_SUPER_MAGIC, unix.BTRFS_SUPER_MAGIC, unix.TMPFS_MAGIC:
		return root, nil
	default:
		// No remote, FUSE, overlay or other unverified filesystem fallback.
		unix.Close(root)
		return -1, ErrUnsupported
	}
}

func openDirAt(parent int, relative string) (int, error) {
	fd, err := unix.Openat2(parent, relative, &unix.OpenHow{Flags: dirFlags, Resolve: confined})
	if err != nil {
		return -1, syscallError(err)
	}
	return fd, nil
}

func (t *target) close() {
	if t.parent >= 0 {
		_ = unix.Close(t.parent)
	}
	_ = unix.Close(t.root)
}

func directoryIdentity(fd int) (Identity, error) {
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return Identity{}, err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFDIR || st.Uid != uint32(os.Geteuid()) || st.Mode&0002 != 0 {
		return Identity{}, ErrScope
	}
	return statIdentity(st), nil
}

func statIdentity(st unix.Stat_t) Identity {
	return Identity{Device: uint64(st.Dev), Inode: st.Ino, Mode: st.Mode, UID: st.Uid, GID: st.Gid}
}

func (t *target) verify(rootPath string) error {
	// Resolve both paths again without links; fail if a directory was moved
	// or the registration now resolves to a different filesystem identity.
	root, err := openRoot(rootPath)
	if err != nil {
		return ErrConflict
	}
	defer unix.Close(root)

	identity, err := directoryIdentity(root)
	if err != nil || identity != t.rootIdentity {
		return ErrConflict
	}
	parent, err := openDirAt(root, t.parentPath)
	if err != nil {
		return ErrConflict
	}
	defer unix.Close(parent)

	identity, err = directoryIdentity(parent)
	if err != nil || identity != t.parentIdentity {
		return ErrConflict
	}
	return nil
}

func verifyPreimage(t *target, review Review) error {
	if t.rootIdentity != review.RootIdentity || t.parentIdentity != review.ParentIdentity || t.verify(review.Scope.RootPath) != nil {
		return ErrConflict
	}
	file, err := readTextAt(t.parent, t.name)
	if err != nil || file.identity != review.FileIdentity || file.text != review.Before {
		return ErrConflict
	}
	return nil
}

func readTextAt(parent int, name string) (preimage, error) {
	fd, err := unix.Openat2(parent, name, &unix.OpenHow{
		Flags:   unix.O_RDONLY | unix.O_CLOEXEC | unix.O_NONBLOCK | unix.O_NOFOLLOW,
		Resolve: confined,
	})
	if err != nil {
		return preimage{}, syscallError(err)
	}
	file := os.NewFile(uintptr(fd), name)
	defer file.Close()

	var before, after unix.Stat_t
	if err := unix.Fstat(fd, &before); err != nil {
		return preimage{}, err
	}
	if before.Mode&unix.S_IFMT != unix.S_IFREG || before.Nlink != 1 || before.Uid != uint32(os.Geteuid()) ||
		before.Mode&(unix.S_ISUID|unix.S_ISGID|unix.S_ISVTX) != 0 {
		return preimage{}, ErrPath
	}
	if before.Size > MaxTextBytes {
		return preimage{}, ErrText
	}
	if size, err := unix.Flistxattr(fd, nil); size != 0 || (err != nil && !errors.Is(err, unix.ENOTSUP)) {
		// Do not silently discard ACLs/xattrs or protected metadata.
		return preimage{}, ErrPath
	}
	content, err := io.ReadAll(io.LimitReader(file, MaxTextBytes+1))
	if err != nil {
		return preimage{}, err
	}
	if err := unix.Fstat(fd, &after); err != nil {
		return preimage{}, err
	}
	if statIdentity(before) != statIdentity(after) || before.Mtim != after.Mtim ||
		before.Ctim != after.Ctim || before.Size != after.Size || before.Nlink != after.Nlink {
		return preimage{}, ErrConflict
	}
	if !validText(string(content)) {
		return preimage{}, ErrText
	}
	return preimage{identity: statIdentity(after), text: string(content)}, nil
}

type stagedFile struct {
	name  string
	image preimage
}

func stageReplacement(parent int, review Review) (stagedFile, error) {
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return stagedFile{}, err
	}
	name := ".clawen-edit-" + hex.EncodeToString(token[:]) + ".stage"
	fd, err := unix.Openat(parent, name, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
	if err != nil {
		return stagedFile{}, err
	}
	file := os.NewFile(uintptr(fd), name)
	defer file.Close()

	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return stagedFile{}, recoveryError(name)
	}
	identity := statIdentity(st)
	ok := false
	defer func() {
		if !ok {
			_ = unlinkOwned(parent, name, identity)
		}
	}()

	if st.Gid != review.FileIdentity.GID {
		if err := unix.Fchown(fd, -1, int(review.FileIdentity.GID)); err != nil {
			return stagedFile{}, err
		}
	}
	if err := unix.Fchmod(fd, review.FileIdentity.Mode&0777); err != nil {
		return stagedFile{}, err
	}
	if _, err := file.WriteString(review.After); err != nil {
		return stagedFile{}, err
	}
	if err := file.Sync(); err != nil {
		return stagedFile{}, err
	}
	if err := unix.Fstat(fd, &st); err != nil {
		return stagedFile{}, err
	}
	identity = statIdentity(st)
	if err := file.Close(); err != nil {
		return stagedFile{}, err
	}

	image, err := readTextAt(parent, name)
	if err != nil || image.identity != identity || image.text != review.After {
		return stagedFile{}, ErrConflict
	}
	ok = true
	return stagedFile{name: name, image: image}, nil
}

func rollback(t *target, stage stagedFile, displaced Identity) bool {
	// Restore displaced path only while the exact staged replacement is
	// still present. Never overwrite another editor's later file contents.
	current, err := readTextAt(t.parent, t.name)
	if err != nil || current != stage.image {
		return false
	}
	if identity, err := entryIdentity(t.parent, stage.name); err != nil || identity != displaced {
		return false
	}
	if err := unix.Renameat2(t.parent, stage.name, t.parent, t.name, unix.RENAME_EXCHANGE); err != nil {
		return false
	}
	recovered, err := readTextAt(t.parent, stage.name)
	return err == nil && recovered == stage.image && unix.Fsync(t.parent) == nil
}

func entryIdentity(parent int, name string) (Identity, error) {
	var st unix.Stat_t
	if err := unix.Fstatat(parent, name, &st, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return Identity{}, err
	}
	return statIdentity(st), nil
}

func unlinkOwned(parent int, name string, identity Identity) error {
	entry, err := entryIdentity(parent, name)
	if err != nil {
		return err
	}
	// Only compare inode/device: chmod/chown during staging may legitimately
	// change other identity fields before a cleanup path is entered.
	if entry.Device != identity.Device || entry.Inode != identity.Inode {
		return ErrConflict
	}
	return unix.Unlinkat(parent, name, 0)
}

func recoveryError(stage string) error {
	return fmt.Errorf("%w (reviewed replacement/backup slot %s; inspect project)", ErrRecoveryRequired, stage)
}

func syscallError(err error) error {
	switch {
	case errors.Is(err, unix.ENOSYS), errors.Is(err, unix.EINVAL), errors.Is(err, unix.EOPNOTSUPP):
		return ErrUnsupported
	case errors.Is(err, unix.ELOOP), errors.Is(err, unix.EXDEV), errors.Is(err, unix.ENOTDIR):
		return ErrPath
	default:
		return err
	}
}
