import { translate } from './i18n.js';
import { errorText } from './runtime-client.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import { providerMark } from './provider-mark.js';
import { agentName, workspaceName, type TeamRoster } from './team-form.js';
import type { TeamAttempt, TeamRun, TeamSnapshot, TeamStatus, TeamTask } from './team-client.js';
import type { TeamRevision } from './team-revision.js';
import type { TeamEdit } from './team-edit.js';

export function statusLabel(status: TeamStatus): string {
    const labels: Record<TeamStatus, string> = {
        proposed: translate('team_view_needs_approval'), queued: translate('team_view_queued'),
        running: translate('team_view_running'), completed: translate('team_view_completed'),
        failed: translate('team_view_failed'), cancelled: translate('team_view_cancelled'),
        interrupted: translate('team_view_interrupted'), rejected: translate('team_view_rejected'),
        'waiting-approval': translate('team_view_waiting_for_approval'),
        blocked: translate('team_view_blocked'), 'report-ready': translate('team_view_ready_for_report'),
        acknowledged: translate('team_view_reported'),
    };
    return labels[status] || translate('team_view_unknown_status');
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

function transcript(sessionId: string, open: (id: string) => void, label = translate('team_view_open_conversation')): HTMLElement {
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
    stopReport(run: TeamRun): void;
    reportRunning(run: TeamRun): boolean;
    canStopReport: boolean;
    openSession(sessionId: string): void;
    canResume: boolean;
    canReport: boolean;
    busy: boolean;
    edit: TeamEdit;
    revision: TeamRevision;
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
    row.append(heading, title(translate('team_view_deliverable'), task.deliverable));

    if (task.dependencies?.length) {
        const dependencies = task.dependencies.map(id => (snapshot.tasks || []).find(item => item.id === id)?.goal || translate('team_view_unavailable_task'));
        row.append(title(translate('team_view_depends_on'), dependencies.join(' · ')));
    }

    if (attempt) {
        const info = node('div', 'team-attempt');
        const provider = roster.providers.find(item => item.id === attempt.provider);
        info.append(providerMark(attempt.provider), node('span', '', provider?.name || attempt.provider),
            node('span', 'team-meta-divider', '·'),
            node('span', '', translate('team_view_attempt') + String(attempt.number)),
            node('span', 'team-meta-divider', '·'),
            node('span', '', attempt.permission === 'reviewed-edit'
                ? translate('team_view_reviewed_edit') : translate('team_view_read_only')));
        row.append(info);
    }

    const failure = task.error || attempt?.error;
    if (failure) row.append(node('p', 'team-task-error', errorText(failure)));

    const result = task.result || attempt?.result;
    if (result) {
        const details = node('details', 'team-result');
        details.append(node('summary', '', translate('team_view_result')), node('pre', '', result));
        row.append(details);
    }

    const proposal = actions.edit.proposal(task, attempt);
    if (proposal) row.append(proposal);
    for (const approval of (snapshot.approvals || []).filter(item => item.taskId === task.id)) row.append(actions.edit.approval(approval));

    const controls = node('footer', 'team-task-actions');
    if (attempt?.sessionId) controls.append(transcript(attempt.sessionId, actions.openSession));

    if (task.skipped) row.append(node('p', 'team-muted', translate('team_view_skipped') + (task.skipReason || '')));
    const skip = actions.revision.skip(snapshot, task, actions.busy);
    if (skip) row.append(skip);

    if (['queued', 'running', 'waiting-approval'].includes(task.status) || (task.status === 'blocked' && !skip)) {
        controls.append(action(translate('team_view_stop_task'), () => actions.cancelTask(task), false, actions.busy));
    }
    if (!task.skipped && ['failed', 'cancelled', 'interrupted'].includes(task.status)
        && !['cancelled', 'rejected', 'acknowledged'].includes(snapshot.run.status)) {
        controls.append(action(translate('team_view_retry_task'), () => actions.retryTask(task), false, actions.busy));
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
    const lead = node('p', 'team-muted', translate('team_view_coordinator') + agentName(run.leadAgentId, roster));
    const controls = node('div', 'team-actions');
    const sourceId = (run as TeamRun & { sourceSessionId?: string }).sourceSessionId;
    const leadChatId = sourceId || run.leadSessionId;
    if (leadChatId) controls.append(transcript(leadChatId, actions.openSession, translate('team_view_open_coordinator_chat')));
    if (run.reportSessionId) controls.append(transcript(run.reportSessionId, actions.openSession, translate('team_view_report_conversation')));

    if (run.status === 'proposed') {
        const notice = node('p', 'team-review-notice', translate('team_view_review_the_tasks_and_dependencies_approving_starts'));
        const name = (id: string) => agentName(id, roster);
        const panel = actions.revision.panel(snapshot);
        if (panel) header.append(eyebrow, goal, lead, notice, panel);
        const revise = actions.revision.control(snapshot, name, actions.busy);
        if (revise) controls.append(revise);
        const locked = actions.busy || actions.revision.editing(run.id);
        controls.append(action(translate('team_view_reject_plan'), () => actions.decide(run, false), false, locked),
            action(translate('team_view_approve_run'), () => actions.decide(run, true), true, locked));
        if (!panel) header.append(eyebrow, goal, lead, notice);
        header.append(controls);
    } else {
        if (['queued', 'running', 'waiting-approval', 'blocked'].includes(run.status)) {
            controls.append(action(translate('team_view_stop_run'), () => actions.cancelRun(run), false, actions.busy));
        }
        if (run.status === 'interrupted' && actions.canResume) {
            controls.append(action(translate('team_view_resume_queue'), () => actions.resume(run), false, actions.busy));
        }
        if (['completed', 'failed', 'interrupted', 'report-ready'].includes(run.status) && actions.canReport && !run.reportSessionId) {
            controls.append(action(translate('team_view_generate_report'), () => actions.report(run), true, actions.busy));
        }

        if (run.reportSessionId && actions.canStopReport && actions.reportRunning(run)) {
            controls.append(action(translate('team_view_stop_report'), () => actions.stopReport(run), false, actions.busy));
        }
        header.append(eyebrow, goal, lead, controls);
    }

    const tasks = [...(snapshot.tasks || [])].sort((left, right) => left.position - right.position);
    const completed = tasks.filter(task => ['completed', 'report-ready', 'acknowledged'].includes(task.status)).length;
    const heading = node('div', 'team-section-heading');
    heading.append(node('h3', '', translate('team_view_tasks')), node('span', 'team-muted', completed + '/' + tasks.length + ' ' + translate('team_view_complete')));
    const list = node('div', 'team-task-list');
    list.append(...tasks.map(task => taskRow(task, snapshot, roster, actions)));
    const history = actions.revision.history(snapshot, id => agentName(id, roster));
    container.append(header);
    if (history) container.append(history);
    container.append(heading, list);
    return container;
}
