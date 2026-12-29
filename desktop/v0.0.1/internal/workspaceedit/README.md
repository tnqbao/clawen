# Reviewed workspace edits (V0.0.3)

This package is a local reviewed replacement engine, **not** a provider
sandbox expansion. It performs no provider, shell, network, Git or remote
operations. The Codex/Claude read-only adapters are unchanged.

## Contract

1. Trusted application code resolves the current registered project workspace,
   agent, task and attempt into `Scope`. The model can supply only
   `Proposal{Path, Replacement}`; it cannot select a root, scope or approval.
2. `Prepare` reads one existing file, validates its complete old and new
   UTF-8 text (64 KiB maximum each), and returns a persistable `Review`.
   The complete before/after bytes, SHA-256 preimage, scope/path and root,
   parent and file identities are bound together in the deterministic
   SHA-256 `ChangeHash`. No project files are changed in Prepare.
3. Display the exact verified before/after or a complete non-truncated diff
   to the user, with the workspace, path, agent, task, hash and scope.
   Create a durable approval for that hash. No ordinary assistant prose
   constitutes an edit request, and no display label constitutes write access.
4. `Apply` receives the trusted current Scope, the persisted Review, an
   unexpired Grant from the approved store record, and a trusted ConsumeGrant
   callback. That callback must check all grant fields against the authoritative
   approved (not revoked/consumed) record and atomically consume it once,
   before any filesystem mutation. An arbitrary caller-provided grant without
   the durable approval is insufficient. The consumed grant is never restored
   automatically, even if applying failed.

The first implementation targets Linux on eligible local filesystems with
`openat2` and atomic `renameat2(RENAME_EXCHANGE)`. Unsupported kernels,
filesystems or platforms return errors; Windows and other platforms
deliberately report `Supported() == false` and never consume approval or
modify any file. Do not enable a Windows edit button until a verified handle-
based implementation exists; cross-compilation alone is not proof.

## Safety boundaries

Single existing regular file only, no creation/deletion, binary changes,
protected dot-files, credential/key filenames, absolute/Windows drive/
traversal paths, symlinks (including ancestors), mount crossings within the
project, multi-link files, special files, foreign ownership, privileged mode
bits, or files with extended attributes/ACLs. The project cannot be the
home directory, its ancestor, or a volume root. Unsupported files are denied
rather than silently losing metadata. Stage preserves ordinary permission
bits and group. Network, FUSE and unverified filesystems are not supported.

Linux opens root/target using no-follow resolved descriptor-relative paths
and repeats root/parent/file identity and preimage checks before and after
grant consumption and before atomic exchange. It serializes app-side writes.
Atomic exchange keeps the displaced original in a random hidden staging
entry until both images verify and the directory is synced. Conflict causes
rollback only if the staged replacement remains exact and displaced entry
identity is known; otherwise `ErrRecoveryRequired` preserves the backup for
manual inspection. A process crash may leave a `.clawen-edit-*.stage`
recovery slot; never auto-reapply a spent approval or auto-delete ambiguous
recovery data. Users should inspect the recovery slot and target before
continuing. Existing content is not silently overwritten on observed conflict.

This is protection against untrusted edit requests and detected conflicts,
not a hostile same-UID OS sandbox: another privileged/local process able to
rename an opened directory or modify an inode concurrently can race ordinary
filesystem operations. Only use on trusted local project directories while
other editors/processes are not actively modifying namespace or target;
the native provider remains read-only. Do not claim a proven isolation
boundary for arbitrary concurrently hostile local programs. Whole-workspace
transactions, new/deleted files and native direct provider write permissions
are future work.

The Linux temp-fixture tests cover exact approval/replay, metadata preservation,
scope/path denial, symlinks, hardlinks, special/binary/oversized files,
conflicting preimages and namespace movement after approval, rollback without
overwriting later work, and concurrent app applies. The Windows test compiles
the explicit fail-closed unsupported implementation.
