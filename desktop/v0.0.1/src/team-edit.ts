import { t } from './i18n.js';
import { setupElement as node } from './setup-elements.js';
import { key, type EditReview, type TeamBinding, type TeamTask, type TeamAttempt, type TeamApproval } from './team-client.js';
import { action } from './team-view.js';
import { errorText } from './runtime-client.js';

const MAX_TEXT_BYTES = 64 * 1024;

interface Hooks {
    refresh(runId: string): Promise<void>;
    changed(): void;
    fail(error: unknown): void;
}

interface DraftForm {
    element: HTMLDetailsElement;
    path: HTMLInputElement;
    replacement: HTMLTextAreaElement;
}

const approvalLabels = (): Record<TeamApproval['status'], string> => ({
    proposed: t('Review required', 'Cần xem xét'), approved: t('Approved', 'Đã duyệt'),
    rejected: t('Rejected', 'Đã từ chối'), revoked: t('Revoked', 'Đã thu hồi'),
    consumed: t('Applying', 'Đang áp dụng'), applied: t('Applied', 'Đã áp dụng'),
    'apply-failed': t('Apply failed', 'Áp dụng thất bại'),
    'recovery-required': t('Manual recovery required', 'Cần phục hồi thủ công'),
});

function label(text: string, control: HTMLElement): HTMLLabelElement {
    const wrapper = node('label', 'team-field');
    wrapper.append(node('span', 'team-field-label', text), control);
    return wrapper;
}

function validReview(review: EditReview, approval: TeamApproval): boolean {
    return review.approvalId === approval.id && review.changeHash === approval.changeHash
        && Array.isArray(review.files) && review.files.length === 1
        && review.files.every(file => typeof file.path === 'string' && file.path.length > 0
            && typeof file.before === 'string' && typeof file.after === 'string');
}

/** Only the backend can produce a valid editable review and apply a grant.
 * Absence of a native safe-write implementation is not a cosmetic toggle. */
export class TeamEdit {
    private supported = false;
    private available = false;
    private busy = new Set<string>();
    private forms = new Map<string, DraftForm>();
    private reviews = new Map<string, EditReview>();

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
            t('Reviewed workspace edits are unavailable on this platform.', 'Sửa workspace có duyệt không được hỗ trợ trên nền tảng này.'));

        const draft = this.forms.get(attempt.id);
        if (draft) return draft.element;

        const element = node('details', 'team-edit-form');
        const path = node('input', 'team-select');
        path.type = 'text';
        path.placeholder = 'docs/readme.md';
        path.setAttribute('autocomplete', 'off');
        path.maxLength = 1024;
        const replacement = node('textarea', 'team-goal');
        replacement.rows = 5;
        replacement.placeholder = t('Exact replacement content', 'Toàn bộ nội dung thay thế chính xác');
        const form = node('form', 'team-edit-form-body');
        const request = action(t('Create review', 'Tạo bản xem xét'), () => {});
        request.type = 'submit';
        const hint = node('p', 'team-field-hint', t('One existing text file in this project. Use a relative path and provide the complete replacement. Nothing is written before approval.',
            'Một tệp văn bản hiện có trong dự án. Nhập đường dẫn tương đối và toàn bộ nội dung thay thế. Chưa ghi tệp trước khi duyệt.'));
        form.append(label(t('Relative file path', 'Đường dẫn tệp tương đối'), path),
            label(t('Replacement', 'Nội dung thay thế'), replacement), hint, request);
        element.append(node('summary', '', t('Propose reviewed edit', 'Đề xuất sửa có duyệt')), form);
        const validate = () => {
            const bytes = new TextEncoder().encode(replacement.value).length;
            request.disabled = !path.value.trim() || bytes > MAX_TEXT_BYTES || this.busy.has(task.id);
        };
        path.addEventListener('input', validate);
        replacement.addEventListener('input', validate);
        form.addEventListener('submit', event => {
            event.preventDefault();
            validate();
            if (request.disabled) return;
            void this.execute(task.id, task.runId, async () => {
                await this.binding.RequestTeamEdit!({
                    runId: task.runId, taskId: task.id, attemptId: attempt.id,
                    path: path.value.trim(), replacement: replacement.value, key: key(),
                });
                path.value = '';
                replacement.value = '';
                element.open = false;
            }, validate);
        });
        validate();
        this.forms.set(attempt.id, { element, path, replacement });
        return element;
    }

    approval(approval: TeamApproval): HTMLElement {
        const row = node('div', 'team-approval-row');
        row.dataset.approvalId = approval.id;
        row.append(node('strong', '', t('Workspace edit', 'Sửa workspace')),
            node('span', 'team-muted', approvalLabels()[approval.status] || t('Unknown status', 'Trạng thái không rõ')));
        if (!['proposed', 'approved'].includes(approval.status)) return row;
        if (!this.supported) {
            row.append(node('p', 'team-muted', t('Exact edit review or safe workspace writes are unavailable here.',
                'Chưa có bản xem xét chính xác hoặc không hỗ trợ ghi tệp an toàn.')));
            return row;
        }

        const review = this.reviews.get(approval.id);
        const busy = this.busy.has(approval.id);
        if (!review || !validReview(review, approval)) {
            row.append(action(t('Review change', 'Xem thay đổi'), () => void this.loadReview(approval), false, busy));
            return row;
        }

        const file = review.files[0];
        const preview = node('div', 'team-edit-review');
        preview.append(node('strong', '', file.path));
        const columns = node('div', 'team-edit-columns');
        for (const [heading, content] of [[t('Before', 'Trước'), file.before], [t('After', 'Sau'), file.after]]) {
            const column = node('section');
            const text = node('pre', '', content);
            text.tabIndex = 0;
            text.setAttribute('aria-label', heading);
            column.append(node('span', 'team-field-label', heading), text);
            columns.append(column);
        }
        preview.append(columns, node('p', 'team-field-hint',
            t('Review the full text. Approval is bound to this exact change; Apply is a separate action.',
                'Xem toàn bộ nội dung. Phê duyệt chỉ có hiệu lực cho thay đổi này; Áp dụng là thao tác riêng.')));
        row.append(preview);

        const expiry = Date.parse(approval.expiresAt);
        const expired = !Number.isFinite(expiry) || expiry <= Date.now();
        if (expired) row.append(node('p', 'team-task-error', t('This review has expired.', 'Bản xem xét đã hết hạn.')));
        if (approval.status === 'proposed') {
            row.append(action(t('Reject change', 'Từ chối thay đổi'), () => void this.decide(approval, false), false, busy || expired),
                action(t('Approve change', 'Duyệt thay đổi'), () => void this.decide(approval, true), true, busy || expired));
        } else if (approval.status === 'approved') {
            row.append(action(t('Apply approved edit', 'Áp dụng thay đổi đã duyệt'), () => void this.apply(approval), true, busy || expired));
        }
        return row;
    }

    private async loadReview(approval: TeamApproval): Promise<void> {
        if (!this.supported || this.busy.has(approval.id)) return;

        this.busy.add(approval.id);
        this.hooks.changed();
        try {
            const review = await this.binding.GetTeamEdit!({ runId: approval.runId, approvalId: approval.id });
            if (!validReview(review, approval)) throw new Error(t('The edit review does not match the pending approval.', 'Bản xem xét không khớp phê duyệt đang chờ.'));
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
        });
    }

    private async execute(id: string, runId: string, operation: () => Promise<void>, refreshForm?: () => void): Promise<void> {
        if (!this.supported || this.busy.has(id)) return;
        this.busy.add(id);
        refreshForm?.();
        this.hooks.changed();
        try {
            await operation();
        } catch (error) {
            this.hooks.fail(errorText(error));
        } finally {
            try { await this.hooks.refresh(runId); } catch (error) { this.hooks.fail(error); }
            this.busy.delete(id);
            refreshForm?.();
            this.hooks.changed();
        }
    }
}
