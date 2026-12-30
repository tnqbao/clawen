# Reviewed workspace edits (V0.0.3)

This is a local reviewed replacement engine, not a provider sandbox expansion.
It performs no provider, shell, network, Git or remote operations. Codex and
Claude remain read-only.

## Contract

1. Trusted app code resolves the registered project workspace, agent, task and
   attempt into Scope. Untrusted proposals contain only a relative path and
   replacement text, never a root, permission, or user approval.
2. PrepareBatch reads 1–8 distinct existing regular text files (64 KiB per
   old/new file; 256 KiB total before and after; persisted JSON <=512 KiB).
   Each exact old/new text, hash, scope, and filesystem identity are bound
   into one deterministic batch hash. Single legacy review hashes still
   validate. Proposal, approval, revocation, and apply are separate UI actions.
3. Display every reviewed path and exact before/after content or complete
   non-truncated diff. Approval covers the entire immutable batch. Any
   missing, changed, overlapping, unsupported or no-op file rejects the batch.
4. ApplyBatch revalidates all preimages before consuming a matching unexpired
   durable approval, and checks every target again before mutation. It
   serializes local app writes. The approval is consumed at most once; all
   terminal outcomes are recorded. Cancellation before consume prevents
   writes; cancellation or failure after consume never restores approval.
5. Crash or ambiguous rollback becomes recovery-required on restart. Inspect
   exact before/after in the persisted review and file contents; never retry
   automatically or blindly delete recovery slots.

## Filesystem constraints

Linux requires verified local ext4/XFS/Btrfs/tmpfs, openat2 no-follow resolution
and renameat2 atomic exchange, no mount crossings within the project.
Original files remain staged until all exchanges are synced and verified.
On failure, reverse the exchanges only where exact staged replacements and
displaced identities match; otherwise leave backups for manual recovery.

Windows requires a fixed local NTFS drive, canonical drive paths, handle-relative
opens with no reparse or symlink traversal, no volume aliases or short aliases,
and single-link regular files. It denies network paths, junctions, read-only,
encrypted, compressed, sparse, offline, hidden, system or temporary targets.
All ancestor directories remain pinned against rename/delete; target files
are opened exclusively before grant consumption. Original identities and
owner/group/DACL digests are checked; in-place writes preserve these metadata.
On write failure, restore every touched original in reverse using the held
exclusive handles and flush/verify. File ownership or permission elevation is
never attempted. Windows native test fixtures exercised exact application,
preimage conflict, rollback, case aliases, hard links and ACL preservation.

Both platforms reject hidden or protected credential/key names, traversal,
DOS aliases, invalid path components, binary text, and oversized changes.
No caller can create, delete or rename files. Home, ancestors of home, and
volume roots are not editable project scopes. Linux also denies foreign
ownership, extended attributes/ACLs, and privileged mode bits.
Unsupported platforms or filesystems fail closed.

This is not an arbitrary concurrent hostile-local-process isolation boundary.
No OS provides simultaneous atomic commit of the whole batch here: Linux
exchanges individual paths and retains backups until verified; Windows holds
exclusive handles and performs in-process rollback. A force-kill or crash
may leave partially completed data; the consumed durable approval and exact
review make this explicitly an uncertain recovery state, not a retriable job.
