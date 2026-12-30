package workspaceedit

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

const forbiddenFileAttrs = windows.FILE_ATTRIBUTE_REPARSE_POINT | windows.FILE_ATTRIBUTE_DIRECTORY |
	windows.FILE_ATTRIBUTE_HIDDEN | windows.FILE_ATTRIBUTE_SYSTEM | windows.FILE_ATTRIBUTE_READONLY |
	windows.FILE_ATTRIBUTE_ENCRYPTED | windows.FILE_ATTRIBUTE_COMPRESSED | windows.FILE_ATTRIBUTE_OFFLINE |
	windows.FILE_ATTRIBUTE_SPARSE_FILE | windows.FILE_ATTRIBUTE_TEMPORARY

type windowsTarget struct {
	dirs         []windows.Handle
	file         *os.File
	root, parent Identity
	rootIndex    int
}

type windowsImage struct {
	identity Identity
	text     string
}

func platformSupported() bool { return true }

func inspect(scope Scope, proposal Proposal) (Review, error) {
	target, err := openWindowsTarget(scope.RootPath, proposal.Path, false)
	if err != nil {
		return Review{}, err
	}
	defer target.close()

	image, err := windowsRead(target.file)
	if err != nil {
		return Review{}, err
	}
	return Review{Scope: scope, Path: proposal.Path, Before: image.text, After: proposal.Replacement,
		RootIdentity: target.root, ParentIdentity: target.parent, FileIdentity: image.identity}, nil
}

func applyReviewed(ctx context.Context, review Review, grant Grant, consume ConsumeGrant) error {
	return applyBatchReviewed(ctx, LegacyBatch(review), grant, consume)
}

func (t *windowsTarget) close() {
	if t.file != nil {
		_ = t.file.Close()
	}
	for i := len(t.dirs) - 1; i >= 0; i-- {
		_ = windows.CloseHandle(t.dirs[i])
	}
}

func winOpenRelative(parent windows.Handle, name string, access, share, options uint32) (windows.Handle, error) {
	value, err := windows.NewNTUnicodeString(name)
	if err != nil {
		return 0, ErrPath
	}
	oa := windows.OBJECT_ATTRIBUTES{Length: uint32(unsafe.Sizeof(windows.OBJECT_ATTRIBUTES{})), RootDirectory: parent,
		ObjectName: value, Attributes: windows.OBJ_CASE_INSENSITIVE | windows.OBJ_DONT_REPARSE}
	var status windows.IO_STATUS_BLOCK
	var handle windows.Handle
	err = windows.NtCreateFile(&handle, access, &oa, &status, nil, 0, share, windows.FILE_OPEN,
		options|windows.FILE_OPEN_REPARSE_POINT|windows.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0)
	if err != nil {
		return 0, ErrPath
	}
	return handle, nil
}

func windowsInfo(handle windows.Handle) (windows.ByHandleFileInformation, error) {
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		return info, ErrPath
	}
	if kind, err := windows.GetFileType(handle); err != nil || kind != windows.FILE_TYPE_DISK {
		return info, ErrUnsupported
	}
	return info, nil
}

func windowsIdentity(handle windows.Handle, info windows.ByHandleFileInformation) (Identity, error) {
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.GROUP_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return Identity{}, ErrPath
	}
	sddl := sd.String()
	if sddl == "" {
		return Identity{}, ErrPath
	}
	return Identity{Device: uint64(info.VolumeSerialNumber), Inode: uint64(info.FileIndexHigh)<<32 | uint64(info.FileIndexLow),
		Mode: info.FileAttributes &^ windows.FILE_ATTRIBUTE_ARCHIVE, SecuritySHA256: hashString(sddl)}, nil
}

func winDirectory(handle windows.Handle, volume uint32, insideProject bool) (Identity, error) {
	info, err := windowsInfo(handle)
	if err != nil {
		return Identity{}, err
	}
	if info.VolumeSerialNumber != volume || info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 ||
		info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return Identity{}, ErrPath
	}
	if insideProject && info.FileAttributes&(windows.FILE_ATTRIBUTE_HIDDEN|windows.FILE_ATTRIBUTE_SYSTEM) != 0 {
		return Identity{}, ErrPath
	}
	return windowsIdentity(handle, info)
}

func winVolume(root string) (windows.Handle, uint32, error) {
	volume := filepath.VolumeName(root)
	if len(volume) != 2 || volume[1] != ':' || !strings.HasPrefix(root, volume+`\`) {
		return 0, 0, ErrUnsupported
	}
	drive, err := windows.UTF16PtrFromString(volume + `\`)
	if err != nil || windows.GetDriveType(drive) != windows.DRIVE_FIXED {
		return 0, 0, ErrUnsupported
	}

	handle, err := windows.CreateFile(drive, windows.FILE_READ_ATTRIBUTES|windows.FILE_TRAVERSE|windows.READ_CONTROL|windows.SYNCHRONIZE,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return 0, 0, ErrPath
	}

	var fs [64]uint16
	var serial uint32
	err = windows.GetVolumeInformationByHandle(handle, nil, 0, &serial, nil, nil, &fs[0], uint32(len(fs)))
	if err != nil || windows.UTF16ToString(fs[:]) != "NTFS" {
		windows.CloseHandle(handle)
		return 0, 0, ErrUnsupported
	}
	// Reject SUBST aliases and non-root volume handles.
	var final [1024]uint16
	length, err := windows.GetFinalPathNameByHandle(handle, &final[0], uint32(len(final)), 0)
	if err != nil || length >= uint32(len(final)) || !strings.EqualFold(windows.UTF16ToString(final[:length]), `\\?\`+volume+`\`) {
		windows.CloseHandle(handle)
		return 0, 0, ErrUnsupported
	}

	if _, err := winDirectory(handle, serial, false); err != nil {
		windows.CloseHandle(handle)
		return 0, 0, err
	}

	return handle, serial, nil
}

func openWindowsTarget(root, path string, write bool) (result *windowsTarget, err error) {
	volume, serial, err := winVolume(root)
	if err != nil {
		return nil, err
	}
	target := &windowsTarget{dirs: []windows.Handle{volume}}
	defer func() {
		if err != nil {
			target.close()
		}
	}()

	// Resolve each component relative to a pinned directory; no sharing for
	// deletion prevents rename/reparse substitution for the held ancestry.
	rootParts := strings.Split(strings.TrimPrefix(root, filepath.VolumeName(root)+`\`), `\`)
	for i, part := range rootParts {
		if part == "" || reservedDOSName(part) || strings.HasSuffix(part, ".") || strings.TrimSpace(part) != part {
			return nil, ErrPath
		}

		identity, err := target.directory(part, serial, i == len(rootParts)-1)
		if err != nil {
			return nil, err
		}
		target.root = identity
	}
	target.rootIndex = len(target.dirs) - 1
	parts := strings.Split(path, "/")
	target.parent = target.root
	for _, part := range parts[:len(parts)-1] {
		identity, err := target.directory(part, serial, true)
		if err != nil {
			return nil, err
		}
		target.parent = identity
	}

	access := uint32(windows.GENERIC_READ | windows.SYNCHRONIZE | windows.READ_CONTROL)
	share := uint32(windows.FILE_SHARE_READ)
	if write {
		access |= windows.GENERIC_WRITE
		// Exclusive data handle: no concurrent open/read/write/rename of
		// the target while the reviewed batch is being committed.
		share = 0
	}

	handle, err := winOpenRelative(target.dirs[len(target.dirs)-1], parts[len(parts)-1], access, share, windows.FILE_NON_DIRECTORY_FILE)
	if err != nil {
		return nil, err
	}
	target.file = os.NewFile(uintptr(handle), parts[len(parts)-1])
	info, err := windowsInfo(handle)
	if err != nil || info.FileAttributes&forbiddenFileAttrs != 0 || info.NumberOfLinks != 1 || info.VolumeSerialNumber != serial {
		return nil, ErrPath
	}

	// NTFS may accept 8.3 aliases; reject any canonical path mismatch so a
	// short alias cannot bypass a protected filename or scope component.
	expected := `\\?\` + filepath.Join(root, filepath.FromSlash(path))
	var final [4096]uint16
	length, err := windows.GetFinalPathNameByHandle(handle, &final[0], uint32(len(final)), 0)
	if err != nil || length >= uint32(len(final)) || !strings.EqualFold(windows.UTF16ToString(final[:length]), expected) {
		return nil, ErrPath
	}

	return target, nil
}

func (t *windowsTarget) directory(name string, volume uint32, insideProject bool) (Identity, error) {
	handle, err := winOpenRelative(t.dirs[len(t.dirs)-1], name, windows.FILE_READ_ATTRIBUTES|windows.FILE_TRAVERSE|windows.READ_CONTROL|windows.SYNCHRONIZE,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, windows.FILE_DIRECTORY_FILE)
	if err != nil {
		return Identity{}, err
	}
	t.dirs = append(t.dirs, handle)
	return winDirectory(handle, volume, insideProject)
}

func windowsRead(file *os.File) (windowsImage, error) {
	handle := windows.Handle(file.Fd())
	info, err := windowsInfo(handle)
	if err != nil || info.FileAttributes&forbiddenFileAttrs != 0 || info.NumberOfLinks != 1 {
		return windowsImage{}, ErrPath
	}
	if info.FileSizeHigh != 0 || info.FileSizeLow > MaxTextBytes {
		return windowsImage{}, ErrText
	}
	identity, err := windowsIdentity(handle, info)
	if err != nil {
		return windowsImage{}, err
	}

	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return windowsImage{}, err
	}
	content, err := io.ReadAll(io.LimitReader(file, MaxTextBytes+1))
	if err != nil {
		return windowsImage{}, err
	}
	after, err := windowsInfo(handle)
	if err != nil || info.FileSizeHigh != after.FileSizeHigh || info.FileSizeLow != after.FileSizeLow ||
		info.LastWriteTime != after.LastWriteTime || info.NumberOfLinks != after.NumberOfLinks {
		return windowsImage{}, ErrConflict
	}
	afterIdentity, err := windowsIdentity(handle, after)
	if err != nil || afterIdentity != identity {
		return windowsImage{}, ErrConflict
	}
	if !validText(string(content)) {
		return windowsImage{}, ErrText
	}
	return windowsImage{identity: identity, text: string(content)}, nil
}
