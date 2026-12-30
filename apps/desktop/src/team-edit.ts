import { translate } from './i18n.js';
import { setupElement as node } from './setup-elements.js';
import { key, type EditReview, type TeamBinding, type TeamTask, type TeamAttempt, type TeamApproval } from './team-client.js';
import { action } from './team-view.js';
import { errorText } from './runtime-client.js';
import { unifiedDiff, type UnifiedDiff } from './team-diff.js';

const MAX_TEXT_BYTES = 64 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024;
const MAX_FILES = 8;
const encoder = new TextEncoder();

interface Hooks {
    refresh(runId: string): Promise<void>;
    changed(): void;
    fail(error: unknown): void;
}

interface DraftFile {
    element: HTMLElement;
    path: HTMLInputElement;
    replacement: HTMLTextAreaElement;
}

const approvalLabels = (): Record<TeamApproval['status'], string> => ({
    proposed: translate('team_edit_review_required'), approved: translate('team_edit_approved'),
    rejected: translate('team_edit_rejected'), revoked: translate('team_edit_revoked'),
    consumed: translate('team_edit_applying'), applied: translate('team_edit_applied'),
    'apply-failed': translate('team_edit_apply_failed'),
    'recovery-required': translate('team_edit_manual_recovery_required'),
});

function label(text: string, control: HTMLElement): HTMLLabelElement {
    const wrapper = node('label', 'team-field');
    wrapper.append(node('span', 'team-field-label', text), control);
    return wrapper;
}

function validReview(review: EditReview, approval: TeamApproval): boolean {
    if (!review || review.approvalId !== approval.id || review.changeHash !== approval.changeHash
        || review.runId !== approval.runId || review.workspaceId !== approval.workspaceId
        || review.agentId !== approval.agentId || review.taskId !== approval.taskId || review.attemptId !== approval.attemptId
        || Date.parse(review.expiresAt) !== Date.parse(approval.expiresAt)) return false;
    if (!Array.isArray(review.files) || !review.files.length || review.files.length > MAX_FILES) return false;

    const paths = new Set<string>();
    let bytes = 0;
    for (const file of review.files) {
        if (!file || typeof file.path !== 'string' || !file.path || paths.has(file.path)
            || typeof file.before !== 'string' || typeof file.after !== 'string' || file.before === file.after) return false;

        const before = encoder.encode(file.before).length;
        const after = encoder.encode(file.after).length;
        if (before > MAX_TEXT_BYTES || after > MAX_TEXT_BYTES) return false;

        paths.add(file.path);
        bytes += before + after;
    }
    return bytes <= MAX_TOTAL_BYTES;
}

function diffStats(additions: number, deletions: number): HTMLElement {
    const stats = node('span', 'team-diff-stats');
    stats.append(node('span', 'team-diff-added', '+' + additions), node('span', 'team-diff-removed', '−' + deletions));
    stats.setAttribute('aria-label', translate('team_edit_additions_lines_added_deletions_lines_removed', { additions, deletions }));
    return stats;
}

type ReviewDiff = { file: EditReview['files'][number]; diff: UnifiedDiff };
const reviewDiffCache = new WeakMap<EditReview, ReviewDiff[]>();

function reviewDiffs(review: EditReview): ReviewDiff[] {
    const cached = reviewDiffCache.get(review);
    if (cached) return cached;

    const files = review.files.map(file => ({ file, diff: unifiedDiff(file.before, file.after) }));
    reviewDiffCache.set(review, files);
    return files;
}

function reviewPanel(review: EditReview, approval: TeamApproval): HTMLElement {
    const preview = node('section', 'team-edit-review');
    const files = reviewDiffs(review);
    const total = files.reduce((counts, item) => ({
        additions: counts.additions + item.diff.additions,
        deletions: counts.deletions + item.diff.deletions,
    }), { additions: 0, deletions: 0 });
    const summary = node('div', 'team-diff-summary');
    summary.append(node('strong', '', files.length === 1 ? translate('team_edit_1_changed_file') : translate('team_edit_filescount_changed_files', { filesCount: files.length })),
        diffStats(total.additions, total.deletions));
    const scope = node('p', 'team-diff-scope');
    scope.append(node('span', '', translate('team_edit_scope')), node('code', '', approval.canonicalRoot || translate('team_edit_registered_project_workspace')));
    preview.append(summary, scope);

    for (const { file, diff } of files) {
        const section = node('section', 'team-diff-file');
        const heading = node('header', 'team-diff-file-header');
        heading.append(node('strong', '', file.path), diffStats(diff.additions, diff.deletions));
        const text = node('pre', 'team-unified-diff');
        text.tabIndex = 0;
        text.setAttribute('aria-label', translate('team_edit_full_diff_for') + file.path);
        const beforeStart = diff.beforeLines ? 1 : 0;
        const afterStart = diff.afterLines ? 1 : 0;
        text.append(node('span', 'team-diff-hunk', `@@ -${beforeStart},${diff.beforeLines} +${afterStart},${diff.afterLines} @@`));
        for (const block of diff.blocks) text.append(node('span', 'team-diff-' + block.kind, block.text.slice(0, -1)));
        section.append(heading, text);
        preview.append(section);
    }

    const hash = node('p', 'team-muted team-diff-hash', translate('team_edit_approval_binds_the_exact_snapshot') + approval.changeHash);
    if (files.some(({ file }) => file.before.includes('\r') || file.after.includes('\r'))) {
        preview.append(node('p', 'team-field-hint', translate('team_edit_denotes_a_carriage_return')));
    }
    preview.append(hash, node('p', 'team-field-hint',
        translate('team_edit_only_the_listed_existing_files_can_change')));
    return preview;
}

/** Only the backend can produce a valid editable review and apply a grant.
 * Absence of a native safe-write implementation is not a cosmetic toggle. */
export class TeamEdit {
    private supported = false;
    private available = false;
    private busy = new Set<string>();
    private forms = new Map<string, HTMLDetailsElement>();
    private reviews = new Map<string, EditReview>();
    private reviewed = new Map<string, string>();
    private uncertain = new Set<string>();
    private invalidated = new Set<string>();

    constructor(private readonly binding: TeamBinding, private readonly hooks: Hooks) {}

    async start(): Promise<void> {
        this.available = [this.binding.TeamEditCapability, this.binding.RequestTeamEdit,
            this.binding.GetTeamEdit, this.binding.DecideTeamEdit, this.binding.ApplyTeamEdit]
            .every(method => typeof method === 'function');
        if (!this.available) return;

        try {
            this.supported = await this.binding.TeamEditCapability!() === true;
        } catch {
            this.supported = false;
        }
        this.hooks.changed();
    }

    proposal(task: TeamTask, attempt: TeamAttempt | undefined): HTMLElement | undefined {
        if (!attempt || task.status !== 'completed' || attempt.status !== 'completed' || !this.available) return;
        if (!this.supported) return node('p', 'team-edit-unavailable',
            translate('team_edit_reviewed_workspace_edits_are_unavailable_on_this'));

        const draft = this.forms.get(attempt.id);
        if (draft) return draft;

        const element = node('details', 'team-edit-form');
        const files: DraftFile[] = [];
        const list = node('div', 'team-edit-draft-files');
        const form = node('form', 'team-edit-form-body');
        const request = action(translate('team_edit_create_review'), () => {});
        request.type = 'submit';
        const add = action(translate('team_edit_add_file'), addFile);
        const summary = node('span', 'team-muted');
        const controls = node('div', 'team-edit-draft-controls');
        controls.append(add, summary, request);
        const hint = node('p', 'team-field-hint', translate('team_edit_up_to8_existing_text_files_in'));
        form.append(list, hint, controls);
        element.append(node('summary', '', translate('team_edit_propose_reviewed_edits')), form);

        const validate = () => {
            const bytes = files.map(file => encoder.encode(file.replacement.value).length);
            const paths = files.map(file => file.path.value.trim());
            const total = bytes.reduce((sum, count) => sum + count, 0);
            const busy = this.busy.has(task.id);
            request.disabled = busy || paths.some(path => !path) || new Set(paths).size !== paths.length
                || bytes.some(count => count > MAX_TEXT_BYTES) || total > MAX_TOTAL_BYTES;
            add.disabled = busy || files.length === MAX_FILES;
            summary.textContent = translate('team_edit_filescount_maxfiles_files', { filesCount: files.length, MAX_FILES });
            for (const file of files) {
                file.path.disabled = busy;
                file.replacement.disabled = busy;
                const remove = file.element.querySelector('button');
                if (remove) remove.disabled = busy || files.length === 1;
            }
        };

        function addFile(): void {
            if (files.length >= MAX_FILES) return;

            const row = node('section', 'team-edit-draft-file');
            const path = node('input', 'team-select');
            path.type = 'text';
            path.placeholder = 'docs/readme.md';
            path.setAttribute('autocomplete', 'off');
            path.maxLength = 1024;
            const replacement = node('textarea', 'team-goal');
            replacement.rows = 4;
            replacement.placeholder = translate('team_edit_exact_replacement_content');
            const file = { element: row, path, replacement };
            const remove = action(translate('team_edit_remove_file'), () => {
                if (files.length === 1) return;
                files.splice(files.indexOf(file), 1);
                row.remove();
                validate();
            });
            const header = node('div', 'team-edit-draft-header');
            header.append(node('strong', '', translate('team_edit_file_change')), remove);
            row.append(header, label(translate('team_edit_relative_file_path'), path),
                label(translate('team_edit_replacement'), replacement));
            path.addEventListener('input', validate);
            replacement.addEventListener('input', validate);
            files.push(file);
            list.append(row);
            validate();
        }

        form.addEventListener('submit', event => {
            event.preventDefault();
            validate();
            if (request.disabled) return;
            void this.execute(task.id, task.runId, async () => {
                await this.binding.RequestTeamEdit!({
                    runId: task.runId, taskId: task.id, attemptId: attempt.id,
                    files: files.map(file => ({ path: file.path.value.trim(), replacement: file.replacement.value })), key: key(),
                });
                list.replaceChildren();
                files.splice(0);
                addFile();
                element.open = false;
            }, validate);
        });
        addFile();
        this.forms.set(attempt.id, element);
        return element;
    }

    approval(approval: TeamApproval): HTMLElement {
        const row = node('div', 'team-approval-row');
        row.dataset.approvalId = approval.id;
        row.append(node('strong', '', translate('team_edit_workspace_edit')),
            node('span', 'team-muted', approvalLabels()[approval.status] || translate('team_edit_unknown_status')));
        if (!['proposed', 'approved'].includes(approval.status)) {
            this.reviews.delete(approval.id);
            this.reviewed.delete(approval.id);
            this.uncertain.delete(approval.id);
            this.invalidated.delete(approval.id);
            if (approval.status === 'recovery-required') row.append(node('p', 'team-task-error',
                translate('team_edit_stop_and_inspect_the_affected_files_and')));
            if (approval.status === 'apply-failed') row.append(node('p', 'team-task-error',
                translate('team_edit_the_approved_changes_were_not_confirmed_applied')));
            return row;
        }
        if (!this.supported) {
            row.append(node('p', 'team-muted', translate('team_edit_exact_edit_review_or_safe_workspace_writes')));
            return row;
        }

        const busy = this.busy.has(approval.id);
        const revoke = () => action(translate('team_edit_cancel_approval'), () => void this.revoke(approval), false, busy);
        if (this.uncertain.has(approval.id)) {
            row.append(node('p', 'team-task-error', translate('team_edit_the_current_approval_status_could_not_be')),
                action(translate('team_edit_refresh_status'), () => void this.refreshStatus(approval), false, busy));
            return row;
        }
        if (this.invalidated.has(approval.id)) {
            row.append(node('p', 'team-task-error', translate('team_edit_apply_was_not_confirmed_do_not_reuse')));
            if (approval.status === 'approved' && this.binding.RevokeTeamEdit) row.append(revoke());
            return row;
        }
        const expiry = Date.parse(approval.expiresAt);
        const expired = !Number.isFinite(expiry) || expiry <= Date.now();
        if (expired) {
            this.reviews.delete(approval.id);
            this.reviewed.delete(approval.id);
            row.append(node('p', 'team-task-error', translate('team_edit_this_review_has_expired_create_a_fresh')));
            return row;
        }
        const review = this.reviews.get(approval.id);
        if (!review || !validReview(review, approval)) {
            this.reviewed.delete(approval.id);
            row.append(action(translate('team_edit_review_changes'), () => void this.loadReview(approval), false, busy));
            return row;
        }

        row.append(reviewPanel(review, approval));
        const acknowledgment = node('label', 'team-edit-ack');
        const checkbox = node('input');
        checkbox.type = 'checkbox';
        checkbox.checked = this.reviewed.get(approval.id) === approval.changeHash;
        checkbox.disabled = busy;
        const ackLabel = translate('team_edit_i_reviewed_all_changed_files_and_the');
        acknowledgment.append(checkbox, node('span', '', ackLabel));

        const controls = node('div', 'team-edit-review-actions');
        const approved = approval.status === 'approved';
        const confirm = action(approved ? translate('team_edit_apply_approved_edits') : translate('team_edit_approve_changes'),
            () => {
                if (this.reviewed.get(approval.id) !== approval.changeHash || Date.parse(approval.expiresAt) <= Date.now()) return;
                if (approved) void this.apply(approval);
                else void this.decide(approval, true);
            }, true, busy || !checkbox.checked);
        checkbox.addEventListener('change', () => {
            if (checkbox.checked) this.reviewed.set(approval.id, approval.changeHash);
            else this.reviewed.delete(approval.id);
            confirm.disabled = busy || !checkbox.checked;
        });
        if (!approved) controls.append(action(translate('team_edit_reject_changes'), () => void this.decide(approval, false), false, busy));
        else if (this.binding.RevokeTeamEdit) controls.append(revoke());
        controls.append(confirm);
        row.append(acknowledgment, controls);
        return row;
    }

    private async loadReview(approval: TeamApproval): Promise<void> {
        if (!this.supported || this.busy.has(approval.id)) return;

        this.busy.add(approval.id);
        this.hooks.changed();
        try {
            const review = await this.binding.GetTeamEdit!({ runId: approval.runId, approvalId: approval.id });
            if (!validReview(review, approval) || review.status !== approval.status) throw new Error(translate('team_edit_the_edit_review_does_not_match_the'));
            this.reviewed.delete(approval.id);
            this.reviews.set(approval.id, review);
        } catch (error) {
            this.hooks.fail(errorText(error));
        } finally {
            this.busy.delete(approval.id);
            this.hooks.changed();
        }
    }

    private decide(approval: TeamApproval, approve: boolean): Promise<void> {
        return this.execute(approval.id, approval.runId, async () => {
            await this.binding.DecideTeamEdit!({
                runId: approval.runId, approvalId: approval.id, changeHash: approval.changeHash, approve, key: key(),
            });
        });
    }

    private apply(approval: TeamApproval): Promise<void> {
        return this.execute(approval.id, approval.runId, async () => {
            await this.binding.ApplyTeamEdit!({
                runId: approval.runId, approvalId: approval.id, changeHash: approval.changeHash,
            });
        }, undefined, true);
    }

    private revoke(approval: TeamApproval): Promise<void> {
        return this.execute(approval.id, approval.runId, async () => {
            await this.binding.RevokeTeamEdit!({
                runId: approval.runId, approvalId: approval.id, changeHash: approval.changeHash, key: key(),
            });
        });
    }

    private async refreshStatus(approval: TeamApproval): Promise<void> {
        if (this.busy.has(approval.id)) return;
        this.busy.add(approval.id);
        this.hooks.changed();
        try {
            await this.hooks.refresh(approval.runId);
            this.uncertain.delete(approval.id);
        } catch (error) {
            this.hooks.fail(errorText(error));
        } finally {
            this.busy.delete(approval.id);
            this.hooks.changed();
        }
    }

    private async execute(id: string, runId: string, operation: () => Promise<void>, refreshForm?: () => void, apply = false): Promise<void> {
        if (!this.supported || this.busy.has(id)) return;
        this.busy.add(id);
        refreshForm?.();
        this.hooks.changed();
        try {
            await operation();
        } catch (error) {
            this.reviews.delete(id);
            this.reviewed.delete(id);
            if (apply) this.invalidated.add(id);
            this.hooks.fail(errorText(error));
        } finally {
            try { await this.hooks.refresh(runId); } catch (error) { this.hooks.fail(error); }
            this.busy.delete(id);
            refreshForm?.();
            this.hooks.changed();
        }
    }
}
