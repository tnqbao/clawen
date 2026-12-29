import { t } from './i18n.js';
import { setupElement as node } from './setup-elements.js';
import { errorText } from './runtime-client.js';
import { key, type RevisionTask, type TeamBinding, type TeamSnapshot, type TeamTask } from './team-client.js';
import { action } from './team-view.js';

interface Hooks { accept(snapshot: TeamSnapshot): void; changed(): void }
interface Draft { revision: number; goal: string; tasks: RevisionTask[]; element: HTMLElement }
type AgentName = (id: string) => string;

const editable = (task: TeamTask): RevisionTask => ({
    id: task.id, workerAgentId: task.workerAgentId, goal: task.goal, deliverable: task.deliverable,
    dependencies: [...(task.dependencies || [])], requiredSkillIds: task.requiredSkillIds,
    assignmentReason: task.assignmentReason,
});

function field(label: string, control: HTMLElement): HTMLElement {
    const wrapper = node('label', 'team-field');
    wrapper.append(node('span', 'team-field-label', label), control);
    return wrapper;
}

function textInput(value: string, label: string, changed: (value: string) => void): HTMLTextAreaElement {
    const input = node('textarea', 'team-goal');
    input.rows = 2;
    input.value = value;
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => changed(input.value));
    return input;
}

function planDiff(beforeGoal: string, before: RevisionTask[], goal: string, tasks: RevisionTask[], name: AgentName): HTMLElement {
    const section = node('section', 'team-plan-diff');
    const prior = new Map(before.map(task => [task.id, task]));
    const next = new Map(tasks.map(task => [task.id, task]));
    const describe = (task: RevisionTask, all: Map<string, RevisionTask>) => [
        name(task.workerAgentId), task.goal, t('Result: ', 'Kết quả: ') + task.deliverable,
        task.dependencies.length ? t('After: ', 'Sau: ') + task.dependencies.map(id => all.get(id)?.goal || t('Removed task', 'Tác vụ đã bỏ')).join(' · ') : '',
        (task.requiredSkillIds || []).join(' · '), task.assignmentReason || '',
    ].filter(Boolean).join('\n');
    const change = (label: string, previous?: string, current?: string) => {
        const row = node('div', 'team-plan-diff-row');
        row.append(node('strong', '', label));
        if (previous !== undefined) row.append(node('p', 'team-diff-before', previous));
        if (current !== undefined) row.append(node('p', 'team-diff-after', current));
        section.append(row);
    };
    if (beforeGoal !== goal) change(t('Objective changed', 'Mục tiêu thay đổi'), beforeGoal, goal);
    for (const task of before) {
        const current = next.get(task.id);
        if (!current) change(t('Assignment removed', 'Bỏ phân công'), describe(task, prior));
        else if (JSON.stringify(task) !== JSON.stringify(current)) change(t('Assignment changed', 'Sửa phân công'), describe(task, prior), describe(current, next));
    }
    for (const task of tasks) if (!prior.has(task.id)) change(t('Assignment added', 'Thêm phân công'), undefined, describe(task, next));
    section.dataset.changed = String(section.childElementCount > 0);
    if (!section.childElementCount) section.append(node('p', 'team-muted', t('No changes yet.', 'Chưa có thay đổi.')));
    return section;
}

/** User edits only the proposed plan. Saving creates a new proposal, never approval. */
export class TeamRevision {
    private drafts = new Map<string, Draft>();
    private skipForms = new Map<string, HTMLElement>();
    private busy = new Set<string>();

    constructor(private readonly binding: TeamBinding, private readonly hooks: Hooks) {}

    editing(runId: string): boolean { return this.drafts.has(runId) || this.busy.has(runId); }

    begin(snapshot: TeamSnapshot, name: AgentName): void {
        const { run } = snapshot;
        if (run.status !== 'proposed' || this.editing(run.id) || !this.binding.ReviseTeamPlan) return;

        const draft: Draft = { revision: run.revision, goal: run.goal, tasks: (snapshot.tasks || []).map(editable),
            element: node('section', 'team-revision-editor') };
        this.drafts.set(run.id, draft);
        this.buildEditor(snapshot, draft, name);
        this.hooks.changed();
    }

    control(snapshot: TeamSnapshot, name: AgentName, locked: boolean): HTMLElement | undefined {
        if (!this.binding.ReviseTeamPlan || snapshot.run.status !== 'proposed') return;
        if (this.drafts.has(snapshot.run.id)) return;
        return action(t('Revise plan', 'Sửa kế hoạch'), () => this.begin(snapshot, name), false, locked);
    }

    panel(snapshot: TeamSnapshot): HTMLElement | undefined {
        const draft = this.drafts.get(snapshot.run.id);
        if (!draft) return;
        if (snapshot.run.status !== 'proposed' || snapshot.run.revision !== draft.revision) {
            this.drafts.delete(snapshot.run.id);
            return node('p', 'team-muted', t('The plan changed elsewhere. Review the latest proposal.', 'Kế hoạch đã được thay đổi. Xem đề xuất mới nhất.'));
        }
        return draft.element;
    }

    history(snapshot: TeamSnapshot, name: AgentName): HTMLElement | undefined {
        const history = [...(snapshot.revisions || [])].sort((a, b) => b.revision - a.revision);
        if (!history.length) return;
        const details = node('details', 'team-revision-history');
        details.append(node('summary', '', t('Revision history', 'Lịch sử chỉnh sửa') + ' · ' + history.length));
        let current = { goal: snapshot.run.goal, tasks: (snapshot.tasks || []).map(editable) };
        for (const previous of history) {
            const row = node('section', 'team-revision-entry');
            row.append(node('strong', '', t('Changes from revision ', 'Thay đổi từ bản ') + previous.revision),
                planDiff(previous.goal, (previous.tasks || []).map(editable), current.goal, current.tasks, name));
            details.append(row);
            current = { goal: previous.goal, tasks: (previous.tasks || []).map(editable) };
        }
        return details;
    }

    private buildEditor(snapshot: TeamSnapshot, draft: Draft, name: AgentName): void {
        const { run } = snapshot;
        const heading = node('strong', '', t('Revise assignments', 'Chỉnh sửa phân công'));
        const guidance = node('p', 'team-muted', t('Edit the objective or assignments, then review the changes. A new approval is required before work starts.', 'Sửa mục tiêu hoặc phân công rồi xem thay đổi. Cần duyệt bản mới trước khi bắt đầu.'));
        const taskList = node('div', 'team-revision-tasks');
        const preview = node('section', 'team-revision-preview');
        const error = node('p', 'team-task-error');
        const controls = node('div', 'team-actions');
        const cancel = action(t('Discard changes', 'Bỏ thay đổi'), () => {
            this.drafts.delete(run.id);
            this.hooks.changed();
        });
        const review = action(t('Review changes', 'Xem thay đổi'), () => showPreview());
        const save = action(t('Save revised plan', 'Lưu kế hoạch mới'), () => void submit(), true);
        const resetPreview = () => {
            preview.hidden = true; save.hidden = true; review.hidden = false; error.textContent = '';
        };
        const showPreview = () => {
            if (!draft.goal.trim() || !draft.tasks.length || draft.tasks.some(task => !task.goal.trim() || !task.deliverable.trim())) {
                error.textContent = t('Fill in the objective, every assignment and expected result.', 'Điền mục tiêu, từng phân công và kết quả mong đợi.');
                return;
            }
            if (draft.tasks.some(task => task.requiredSkillIds?.length && !task.assignmentReason?.trim())) {
                error.textContent = t('Explain why the chosen agent is suitable for every assignment.', 'Giải thích tại sao agent phù hợp với mỗi phân công.');
                return;
            }
            const original = (snapshot.tasks || []).map(editable);
            const diff = planDiff(run.goal, original, draft.goal, draft.tasks, name);
            if (diff.dataset.changed !== 'true') {
                error.textContent = t('Make a change before saving.', 'Thực hiện thay đổi trước khi lưu.');
                return;
            }
            preview.replaceChildren(node('strong', '', t('Review before saving', 'Kiểm tra trước khi lưu')), diff);
            preview.hidden = false; save.hidden = false; review.hidden = true; error.textContent = '';
        };
        const submit = async () => {
            if (this.busy.has(run.id)) return;
            this.busy.add(run.id);
            const active = [...draft.element.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement | HTMLSelectElement>('input:not(:disabled),button:not(:disabled),textarea:not(:disabled),select:not(:disabled)')];
            active.forEach(item => { item.disabled = true; });
            try {
                const result = await this.binding.ReviseTeamPlan!({ runId: run.id, revision: draft.revision, key: key(),
                    goal: draft.goal.trim(), tasks: draft.tasks.map(task => ({ ...task, goal: task.goal.trim(), deliverable: task.deliverable.trim() })) });
                this.drafts.delete(run.id);
                this.hooks.accept(result);
            } catch (failure) {
                error.textContent = errorText(failure);
                active.forEach(item => { item.disabled = false; });
            } finally {
                this.busy.delete(run.id);
                this.hooks.changed();
            }
        };
        const renderTasks = () => {
            taskList.replaceChildren();
            for (const [index, task] of draft.tasks.entries()) {
                const row = node('section', 'team-revision-task');
                const header = node('div', 'lead-plan-heading');
                header.append(node('strong', '', String(index + 1) + '. ' + name(task.workerAgentId)),
                    action(t('Remove', 'Bỏ'), () => {
                        draft.tasks = draft.tasks.filter(other => other.id !== task.id);
                        for (const other of draft.tasks) other.dependencies = other.dependencies.filter(id => id !== task.id);
                        resetPreview(); renderTasks();
                    }, false, draft.tasks.length === 1));
                const goalLabel = t('Assignment', 'Phân công');
                const resultLabel = t('Expected result', 'Kết quả mong đợi');
                row.append(header, field(goalLabel, textInput(task.goal, goalLabel, value => { task.goal = value; resetPreview(); })),
                    field(resultLabel, textInput(task.deliverable, resultLabel, value => { task.deliverable = value; resetPreview(); })));
                if (task.requiredSkillIds?.length) {
                    const why = t('Why this agent', 'Lý do chọn agent');
                    row.append(node('small', 'team-muted', t('Skills: ', 'Kỹ năng: ') + task.requiredSkillIds.join(' · ')),
                        field(why, textInput(task.assignmentReason || '', why, value => { task.assignmentReason = value; resetPreview(); })));
                }
                if (draft.tasks.length > 1) {
                    const dependencies = node('fieldset', 'team-revision-dependencies');
                    dependencies.append(node('legend', '', t('Wait for', 'Chờ tác vụ')));
                    for (const other of draft.tasks.filter(other => other.id !== task.id)) {
                        const label = node('label');
                        const input = node('input');
                        input.type = 'checkbox';
                        input.checked = task.dependencies.includes(other.id);
                        input.addEventListener('change', () => {
                            task.dependencies = input.checked ? [...task.dependencies, other.id] : task.dependencies.filter(id => id !== other.id);
                            resetPreview();
                        });
                        label.append(input, node('span', '', other.goal || name(other.workerAgentId)));
                        dependencies.append(label);
                    }
                    row.append(dependencies);
                }
                taskList.append(row);
            }
        };
        const templates = [...new Map((snapshot.tasks || []).map(task => [task.workerAgentId, task])).values()];
        const select = node('select', 'team-select');
        select.setAttribute('aria-label', t('Agent for new assignment', 'Agent nhận phân công mới'));
        for (const task of templates) {
            const option = node('option', '', name(task.workerAgentId));
            option.value = task.workerAgentId;
            select.append(option);
        }
        const add = action(t('Add assignment', 'Thêm phân công'), () => {
            const template = templates.find(task => task.workerAgentId === select.value);
            if (!template) return;
            draft.tasks.push({ ...editable(template), id: 'task-new-' + key(), goal: '', deliverable: '', dependencies: [], assignmentReason: template.requiredSkillIds?.length ? '' : undefined });
            resetPreview(); renderTasks();
        });
        const addRow = node('div', 'team-revision-add');
        addRow.append(select, add);
        controls.append(cancel, review, save);
        draft.element.append(heading, guidance, field(t('Objective', 'Mục tiêu'), textInput(draft.goal, t('Objective', 'Mục tiêu'), value => { draft.goal = value; resetPreview(); })),
            taskList, addRow, preview, error, controls);
        resetPreview(); renderTasks();
    }

    skip(snapshot: TeamSnapshot, task: TeamTask, locked: boolean): HTMLElement | undefined {
        if (!this.binding.SkipBlockedTeamTask || task.status !== 'blocked' || task.skipped
            || !['blocked', 'queued', 'running', 'waiting-approval', 'interrupted'].includes(snapshot.run.status)) {
            this.skipForms.delete(task.id);
            return;
        }
        const existing = this.skipForms.get(task.id);
        if (existing) return existing;
        return action(t('Skip blocked task', 'Bỏ tác vụ bị chặn'), () => {
            this.skipForms.set(task.id, this.skipForm(snapshot, task));
            this.hooks.changed();
        }, false, locked || this.busy.has(snapshot.run.id));
    }

    private skipForm(snapshot: TeamSnapshot, task: TeamTask): HTMLElement {
        const container = node('section', 'team-revision-editor');
        const affected = new Set([task.id]);
        const children = new Map<string, string[]>();
        for (const item of snapshot.tasks || []) for (const dep of item.dependencies || []) {
            const list = children.get(dep) || [];
            list.push(item.id); children.set(dep, list);
        }
        const queue = [task.id];
        for (const id of queue) for (const child of children.get(id) || []) if (!affected.has(child)) {
            affected.add(child); queue.push(child);
        }
        affected.delete(task.id);
        const note = t('Skipping records this task as cancelled, not completed. Dependent tasks remain blocked; independent work may continue.', 'Bỏ qua sẽ ghi tác vụ là đã hủy, không phải hoàn thành. Tác vụ phụ thuộc vẫn bị chặn; việc độc lập có thể tiếp tục.');
        const reason = node('textarea', 'team-goal');
        reason.rows = 2;
        reason.setAttribute('aria-label', t('Reason for skipping', 'Lý do bỏ qua'));
        const error = node('p', 'team-task-error');
        const controls = node('div', 'team-actions');
        const cancel = action(t('Keep task', 'Giữ tác vụ'), () => { this.skipForms.delete(task.id); this.hooks.changed(); });
        const confirm = action(t('Confirm skip', 'Xác nhận bỏ qua'), async () => {
            if (!reason.value.trim() || this.busy.has(snapshot.run.id)) return;
            this.busy.add(snapshot.run.id);
            confirm.disabled = cancel.disabled = reason.disabled = true;
            try {
                const updated = await this.binding.SkipBlockedTeamTask!({ taskId: task.id, revision: snapshot.run.revision, reason: reason.value.trim(), key: key() });
                this.skipForms.delete(task.id);
                this.hooks.accept(updated);
            } catch (failure) {
                error.textContent = errorText(failure);
                confirm.disabled = cancel.disabled = reason.disabled = false;
            } finally {
                this.busy.delete(snapshot.run.id); this.hooks.changed();
            }
        }, false, true);
        reason.addEventListener('input', () => { confirm.disabled = !reason.value.trim(); });
        controls.append(cancel, confirm);
        container.append(node('strong', '', t('Skip this task?', 'Bỏ qua tác vụ này?')), node('p', '', note));
        if (affected.size) container.append(node('p', 'team-muted', String(affected.size) + t(' dependent assignment(s) will not be unblocked.', ' phân công phụ thuộc sẽ không được mở khóa.')));
        container.append(field(t('Reason for skipping', 'Lý do bỏ qua'), reason), error, controls);
        return container;
    }
}
