import { t } from './i18n.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import { providerMark } from './provider-mark.js';
import { agentName, workspaceName, type TeamRoster } from './team-form.js';
import type { TeamAttempt, TeamRun, TeamSnapshot, TeamStatus, TeamTask, TeamApproval } from './team-client.js';

export function statusLabel(status: TeamStatus): string {
    const labels: Record<TeamStatus, string> = {
        proposed: t('Needs approval', 'Chờ duyệt'), queued: t('Queued', 'Trong hàng đợi'),
        running: t('Running', 'Đang thực hiện'), completed: t('Completed', 'Hoàn thành'),
        failed: t('Failed', 'Thất bại'), cancelled: t('Cancelled', 'Đã hủy'),
        interrupted: t('Interrupted', 'Gián đoạn'), rejected: t('Rejected', 'Đã từ chối'),
        'waiting-approval': t('Waiting for approval', 'Chờ phê duyệt'),
        blocked: t('Blocked', 'Bị chặn'), 'report-ready': t('Ready for report', 'Sẵn sàng báo cáo'),
        acknowledged: t('Reported', 'Đã báo cáo'),
    };
    return labels[status] || t('Unknown status', 'Trạng thái không rõ');
}

export function statusBadge(status: TeamStatus): HTMLElement {
    const badge = node('span', 'team-status', statusLabel(status));
    badge.dataset.status = status;
    badge.prepend(node('i'));
    return badge;
}

export function action(label: string, onClick: () => void, primary = false, busy = false): HTMLButtonElement {
    const item = button(label, 'team-action' + (primary ? ' primary' : ''));
    item.disabled = busy;
    item.addEventListener('click', onClick);
    return item;
}

function title(label: string, text: string): HTMLElement {
    const container = node('div', 'team-task-field');
    container.append(node('span', 'team-field-label', label), node('p', '', text));
    return container;
}

function transcript(sessionId: string, open: (id: string) => void, label = t('Open conversation', 'Mở hội thoại')): HTMLElement {
    const link = action(label, () => open(sessionId));
    link.disabled = !sessionId;
    return link;
}

function latestAttempt(task: TeamTask, snapshot: TeamSnapshot): TeamAttempt | undefined {
    return (snapshot.attempts || []).filter(item => item.taskId === task.id)
        .reduce<TeamAttempt | undefined>((current, item) => !current || item.number > current.number ? item : current, undefined);
}

export interface TeamActions {
    decide(run: TeamRun, approve: boolean): void;
    cancelRun(run: TeamRun): void;
    cancelTask(task: TeamTask): void;
    retryTask(task: TeamTask): void;
    resume(run: TeamRun): void;
    report(run: TeamRun): void;
    openSession(sessionId: string): void;
    canResume: boolean;
    canReport: boolean;
    busy: boolean;
}

function approvalRow(approval: TeamApproval): HTMLElement {
    const row = node('div', 'team-approval-row');
    const status = approval.status === 'proposed' ? t('Review required', 'Cần xem xét')
        : approval.status === 'approved' ? t('Approved', 'Đã duyệt')
        : approval.status === 'rejected' ? t('Rejected', 'Đã từ chối')
        : approval.status === 'revoked' ? t('Revoked', 'Đã thu hồi')
        : t('Applied or consumed', 'Đã sử dụng');
    row.append(node('strong', '', t('Workspace edit', 'Sửa workspace')), node('span', 'team-muted', status));

    if (approval.status === 'proposed') {
        // The UI must never substitute an approval hash or file path for the
        // actual reviewed diff. Until that API exists, no write action appears.
        row.append(node('p', 'team-muted', t('An exact edit review is not available here yet. No changes can be applied from this view.',
            'Chưa có bản diff để xem xét chính xác. Không thể áp dụng thay đổi từ màn hình này.')));
    }

    return row;
}

function taskRow(task: TeamTask, snapshot: TeamSnapshot, roster: TeamRoster, actions: TeamActions): HTMLElement {
    const row = node('article', 'team-task');
    row.dataset.teamTask = task.id;
    const worker = roster.agents.find(item => item.id === task.workerAgentId);
    const attempt = latestAttempt(task, snapshot);
    const heading = node('header', 'team-task-heading');
    const image = node('img', 'team-avatar');
    image.src = 'avatars/' + (worker?.avatar || 'black') + '.png';
    image.alt = '';
    const copy = node('div', 'team-task-title');
    copy.append(node('strong', '', task.goal), node('span', 'team-muted', agentName(task.workerAgentId, roster)));
    heading.append(image, copy, statusBadge(task.status));
    row.append(heading, title(t('Deliverable', 'Kết quả cần có'), task.deliverable));

    if (task.dependencies?.length) {
        const dependencies = task.dependencies.map(id => (snapshot.tasks || []).find(item => item.id === id)?.goal || t('Unavailable task', 'Tác vụ không khả dụng'));
        row.append(title(t('Depends on', 'Phụ thuộc'), dependencies.join(' · ')));
    }

    if (attempt) {
        const info = node('div', 'team-attempt');
        const provider = roster.providers.find(item => item.id === attempt.provider);
        info.append(providerMark(attempt.provider), node('span', '', provider?.name || attempt.provider),
            node('span', 'team-meta-divider', '·'),
            node('span', '', t('Attempt ', 'Lượt ') + String(attempt.number)),
            node('span', 'team-meta-divider', '·'),
            node('span', '', attempt.permission === 'reviewed-edit'
                ? t('Reviewed edit', 'Sửa có duyệt') : t('Read-only', 'Chỉ đọc')));
        row.append(info);
    }

    const failure = task.error || attempt?.error;
    if (failure) row.append(node('p', 'team-task-error', failure));

    const result = task.result || attempt?.result;
    if (result) {
        const details = node('details', 'team-result');
        details.append(node('summary', '', t('Result', 'Kết quả')), node('pre', '', result));
        row.append(details);
    }

    for (const approval of (snapshot.approvals || []).filter(item => item.taskId === task.id)) row.append(approvalRow(approval));

    const controls = node('footer', 'team-task-actions');
    if (attempt?.sessionId) controls.append(transcript(attempt.sessionId, actions.openSession));

    if (['queued', 'running', 'waiting-approval', 'blocked'].includes(task.status)) {
        controls.append(action(t('Stop task', 'Dừng tác vụ'), () => actions.cancelTask(task), false, actions.busy));
    }
    if (['failed', 'cancelled', 'interrupted'].includes(task.status)
        && !['cancelled', 'rejected', 'acknowledged'].includes(snapshot.run.status)) {
        controls.append(action(t('Retry task', 'Thử lại tác vụ'), () => actions.retryTask(task), false, actions.busy));
    }
    if (controls.childElementCount) row.append(controls);

    return row;
}

export function renderRun(snapshot: TeamSnapshot, roster: TeamRoster, actions: TeamActions): HTMLElement {
    const run = snapshot.run;
    const container = node('article', 'team-run-detail');
    const header = node('header', 'team-run-header');
    const eyebrow = node('div', 'team-run-eyebrow');
    eyebrow.append(node('span', '', workspaceName(run.workspaceId, roster)), statusBadge(run.status));
    const goal = node('h2', '', run.goal);
    const lead = node('p', 'team-muted', t('Lead: ', 'Agent trưởng: ') + agentName(run.leadAgentId, roster));
    const controls = node('div', 'team-actions');
    if (run.leadSessionId) controls.append(transcript(run.leadSessionId, actions.openSession, t('Lead conversation', 'Hội thoại agent trưởng')));
    if (run.reportSessionId) controls.append(transcript(run.reportSessionId, actions.openSession, t('Open report', 'Mở báo cáo')));

    if (run.status === 'proposed') {
        const notice = node('p', 'team-review-notice', t('Review the tasks and dependencies. Approving starts workers using their own providers; rejecting starts none.',
            'Xem các tác vụ và phụ thuộc. Duyệt để các agent bắt đầu với provider riêng; từ chối thì không chạy.'));
        controls.append(action(t('Reject plan', 'Từ chối kế hoạch'), () => actions.decide(run, false), false, actions.busy),
            action(t('Approve & run', 'Duyệt & chạy'), () => actions.decide(run, true), true, actions.busy));
        header.append(eyebrow, goal, lead, notice, controls);
    } else {
        if (['queued', 'running', 'waiting-approval', 'blocked'].includes(run.status)) {
            controls.append(action(t('Stop run', 'Dừng nhóm'), () => actions.cancelRun(run), false, actions.busy));
        }
        if (run.status === 'interrupted' && actions.canResume) {
            controls.append(action(t('Resume queue', 'Tiếp tục hàng đợi'), () => actions.resume(run), false, actions.busy));
        }
        if (run.status === 'report-ready' && actions.canReport && !run.reportSessionId) {
            controls.append(action(t('Generate report', 'Tạo báo cáo'), () => actions.report(run), true, actions.busy));
        }

        header.append(eyebrow, goal, lead, controls);
    }

    const tasks = [...(snapshot.tasks || [])].sort((left, right) => left.position - right.position);
    const completed = tasks.filter(task => ['completed', 'report-ready', 'acknowledged'].includes(task.status)).length;
    const heading = node('div', 'team-section-heading');
    heading.append(node('h3', '', t('Tasks', 'Tác vụ')), node('span', 'team-muted', completed + '/' + tasks.length + ' ' + t('complete', 'hoàn thành')));
    const list = node('div', 'team-task-list');
    list.append(...tasks.map(task => taskRow(task, snapshot, roster, actions)));
    container.append(header, heading, list);
    return container;
}
