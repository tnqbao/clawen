import { translate } from './i18n.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import {
    teamBinding, key, type TeamBinding, type PlanInput, type PlanRequest,
    type ProposalResult, type TeamRun, type TeamSnapshot,
} from './team-client.js';
import { TeamState } from './team-state.js';
import { TeamRevision } from './team-revision.js';
import { TeamEdit } from './team-edit.js';
import { TeamPlanForm, workspaceName, type TeamRoster } from './team-form.js';
import { TeamLauncher } from './team-launcher.js';
import { action, statusBadge, statusLabel, renderRun } from './team-view.js';
import { errorText, subscribeToRuns, type RunStatus } from './runtime-client.js';

const PENDING_REQUEST = 'clawen.team.pending-request.v1';
const POLL_INTERVAL = 900;
const PENDING = 'pending';
const NEW = 'new';
const LAUNCH = 'launch';

interface Hooks {
    reveal(): void;
    layoutChanged(): void;
    openSession(id: string): void;
}

function tasksIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI!, 'path');
    path.setAttribute('d', 'M7 5h10M7 10h10M7 15h10M2.5 4.5 3.8 6 6 3.5M2.5 9.5 3.8 11 6 8.5M2.5 14.5 3.8 16 6 13.5');
    svg.append(path);
    return svg;
}

export class TeamWorkspace {
    private readonly page = node('section', 'team-workspace');
    private readonly rail = button('', 'rail-button');
    private readonly list = node('div', 'team-run-list');
    private readonly detail = node('section', 'team-detail');
    private readonly notice = node('p', 'team-notice');
    private readonly search = node('input', 'team-search');
    private readonly newRun = button(translate('team_workspace_new_run'), 'team-action');
    private readonly state: TeamState;
    private readonly edit: TeamEdit;
    private readonly revision: TeamRevision;
    private readonly form: TeamPlanForm;
    private readonly launcher?: TeamLauncher;
    private roster: TeamRoster = { agents: [], projects: [], workspaces: [], providers: [] };
    private selected = NEW;
    private pending?: PlanRequest;
    private timer = 0;
    private busy = false;
    private requested = false;
    private polling = false;
    private planEpoch = 0;
    private rosterRevision = 0;
    private started = false;
    private readonly sessionStatuses = new Map<string, RunStatus>();
    private readonly projectRouting: boolean;

    constructor(private readonly binding: TeamBinding, private readonly hooks: Hooks) {
        this.projectRouting = typeof (binding as TeamBinding & { RequestProjectPlan?: unknown }).RequestProjectPlan === 'function';
        if (this.projectRouting) {
            this.selected = '';
            this.launcher = new TeamLauncher(projectId => binding.ListProjectAgents!(projectId), (workspace, agentId) => {
                this.close();
                window.dispatchEvent(new CustomEvent('clawen:lead-chat-open', { detail: { agentId, workspaceId: workspace.id, review: true } }));
            }, () => this.select(NEW), () => binding.PickWorkspace());
        }

        this.state = new TeamState(binding, () => this.render(), error => this.fail(error));
        this.revision = new TeamRevision(binding, { accept: snapshot => { this.state.accept(snapshot); void this.state.afterCommand(snapshot.run.id, snapshot); }, changed: () => this.renderDetail() });
        this.edit = new TeamEdit(binding, { refresh: id => this.state.afterCommand(id), changed: () => this.renderDetail(), fail: error => this.fail(error) });
        this.form = new TeamPlanForm(input => void this.requestPlan(input), () => this.select(this.state.runs[0]?.id || ''));

        this.page.id = 'teamTasksPage';
        this.page.hidden = true;
        this.page.setAttribute('aria-labelledby', 'teamTasksTitle');
        this.rail.id = 'railTasks';
        this.rail.title = translate('team_workspace_team_tasks');
        this.rail.setAttribute('aria-label', this.rail.title);
        this.rail.setAttribute('aria-controls', this.page.id);
        this.rail.setAttribute('aria-pressed', 'false');
        this.rail.append(tasksIcon(), node('span', 'rail-label', translate('team_workspace_tasks')));
        this.rail.addEventListener('click', () => this.open());
        window.addEventListener('clawen:open-team-tasks', event => {
            this.open();
            const detail = (event as CustomEvent<{ runId?: string; newRun?: boolean }>).detail;
            if (detail?.newRun) this.select(this.projectRouting ? LAUNCH : NEW);
            else if (detail?.runId) this.select(detail.runId);
        });
        subscribeToRuns(event => {
            if (!event?.sessionId || !event.status) return;
            this.sessionStatuses.set(event.sessionId, event.status);
            if (this.state.snapshots.get(this.selected)?.run.reportSessionId === event.sessionId) this.renderDetail();
        });
        document.getElementById('railPrimary')?.append(this.rail);

        const header = node('header', 'team-topbar');
        const title = node('h1', '', translate('team_workspace_team_tasks'));
        title.id = 'teamTasksTitle';
        const subtitle = node('span', 'team-muted', translate('team_workspace_follow_your_team_s_work'));
        const label = node('div', 'team-topbar-label');
        label.append(title, subtitle);
        const refresh = action(translate('team_workspace_refresh'), () => void this.refresh());
        this.newRun.id = 'teamNewRun';
        this.newRun.addEventListener('click', () => this.select(this.projectRouting ? LAUNCH : NEW));
        if (this.projectRouting) {
            this.newRun.textContent = translate('team_workspace_assign_work');
            this.newRun.classList.add('primary');
            const more = node('details', 'team-topbar-more');
            const summary = node('summary', '', '···');
            summary.setAttribute('aria-label', translate('team_workspace_more_actions'));
            refresh.addEventListener('click', () => { more.open = false; });
            more.append(summary, refresh);
            header.append(label, this.newRun, more);
        } else header.append(label, refresh, this.newRun);

        const sidebar = node('aside', 'team-runs');
        sidebar.setAttribute('aria-label', translate('team_workspace_team_runs'));
        this.search.type = 'search';
        this.search.placeholder = translate('team_workspace_find_a_run');
        this.search.setAttribute('aria-label', this.search.placeholder);
        this.search.addEventListener('input', () => this.renderList());
        sidebar.append(this.search, this.list);
        this.detail.setAttribute('aria-label', translate('team_workspace_team_task_details'));
        const body = node('div', 'team-body');
        body.append(sidebar, this.detail);
        this.notice.hidden = true;
        this.notice.setAttribute('role', 'status');
        this.notice.setAttribute('aria-live', 'polite');

        this.page.append(header, this.notice, body);
        document.getElementById('panel-chat')?.prepend(this.page);
        window.addEventListener('clawen:runtime-ready', () => void this.start());
        for (const name of ['clawen:roster-changed', 'clawen:providers-changed']) {
            window.addEventListener(name, () => void this.refreshRoster().catch(error => this.fail(error)));
        }
    }

    get active(): boolean { return !this.page.hidden; }

    open(): void {
        window.dispatchEvent(new Event('clawen:close-settings'));
        this.page.hidden = false;
        document.body.classList.add('team-active');
        this.hooks.reveal();
        this.render();
        this.rail.focus();
        if (!this.started) void this.start();
        else void this.refresh();
    }

    close(): void {
        if (!this.active) return;

        this.page.hidden = true;
        document.body.classList.remove('team-active');
        this.rail.setAttribute('aria-pressed', 'false');
        this.hooks.layoutChanged();
    }

    updateControls(visible: boolean): void {
        this.rail.setAttribute('aria-pressed', String(this.active && visible));
    }

    private async start(): Promise<void> {
        if (this.started) return;

        this.started = true;
        try {
            await Promise.all([this.state.start(), this.refreshRoster(), this.edit.start()]);
            if (!this.state.hasLiveEvents) this.setNotice(translate('team_workspace_live_task_events_are_unavailable_use_refresh'));
            if ((this.selected === NEW || !this.selected) && this.state.runs.length) this.select(this.state.runs[0].id);
            else this.render();
            let pendingId: string | null = null;
            try { pendingId = sessionStorage.getItem(PENDING_REQUEST); } catch {}
            if (pendingId) {
                this.selected = PENDING;
                await this.collect(pendingId);
            }
        } catch (error) {
            this.fail(error);
        }
    }

    private async refresh(): Promise<void> {
        try {
            await Promise.all([this.state.refreshList(), this.refreshRoster()]);
            if (this.selected !== NEW && this.selected !== PENDING && this.selected !== LAUNCH && this.selected) await this.state.loadSelected(this.selected);
            if (this.pending?.status === 'running') await this.collect(this.pending.id);
            this.render();
        } catch (error) {
            this.fail(error);
        }
    }

    private async refreshRoster(): Promise<void> {
        const revision = ++this.rosterRevision;
        const [agents, projects, workspaces, providers, sessions] = await Promise.all([
            this.binding.ListAgents(), this.binding.ListProjects(), this.binding.ListWorkspaces(''), this.binding.ListProviders(), this.binding.ListSessions(''),
        ]);
        if (revision !== this.rosterRevision) return;

        for (const session of sessions || []) if (!this.sessionStatuses.has(session.id)) this.sessionStatuses.set(session.id, session.status);
        this.roster = { agents: agents || [], projects: projects || [], workspaces: workspaces || [], providers: providers || [] };
        this.form.update(this.roster);
        if (this.launcher && this.active && (!this.selected || this.selected === LAUNCH)) this.launcher.update(this.roster);
        this.render();
    }

    private renderList(): void {
        const query = this.search.value.trim().toLocaleLowerCase();
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.teamRun : undefined;
        const entries: HTMLElement[] = [];
        const matching = this.state.runs.filter(run => !query || [run.goal, workspaceName(run.workspaceId, this.roster), statusLabel(run.status)]
            .join(' ').toLocaleLowerCase().includes(query));

        if (this.pending) entries.push(this.listEntry(PENDING, this.pending.goal, this.pending.status));
        for (const run of matching) {
            entries.push(this.listEntry(run.id, run.goal, run.status, workspaceName(run.workspaceId, this.roster)));
        }

        if (!entries.length) entries.push(node('p', 'team-empty-list', query
            ? translate('team_workspace_no_matching_runs') : translate('team_workspace_no_team_runs_yet')));
        this.list.replaceChildren(...entries);
        if (previous) this.list.querySelector<HTMLElement>('[data-team-run="' + CSS.escape(previous) + '"]')?.focus();
    }

    private listEntry(id: string, goal: string, status: TeamRun['status'], context = ''): HTMLElement {
        const entry = button('', 'team-run-entry');
        entry.dataset.teamRun = id;
        entry.setAttribute('aria-current', String(id === this.selected));
        const title = node('strong', '', goal);
        title.title = goal;
        entry.append(title, statusBadge(status));
        if (context) entry.append(node('span', 'team-muted team-run-context', context));
        entry.addEventListener('click', () => this.select(id));
        return entry;
    }

    private select(id: string): void {
        if (id === NEW && (this.requested || this.pending?.status === 'running')) return;
        this.selected = id;
        if (id === LAUNCH) this.launcher?.update(this.roster);
        this.setNotice('');
        this.render();
        if (id && id !== NEW && id !== PENDING && id !== LAUNCH) {
            void this.state.loadSelected(id).then(() => {
                if (this.selected === id) this.renderDetail();
            }).catch(error => this.fail(error));
        }
    }

    private render(): void {
        if (!this.active) return;

        this.newRun.disabled = this.requested || this.pending?.status === 'running';
        this.newRun.hidden = !!this.launcher && (!this.selected || this.selected === LAUNCH);
        this.page.classList.toggle('team-no-history', this.projectRouting && this.state.runs.length === 0 && !this.pending);
        this.renderList();
        this.renderDetail();
    }

    private renderDetail(): void {
        if (!this.active) return;

        if (this.launcher && (!this.selected || this.selected === LAUNCH)) {
            if (!this.detail.contains(this.launcher.element)) {
                this.launcher.update(this.roster);
                this.detail.replaceChildren(this.launcher.element);
            }
            return;
        }

        // While the user types a new objective, live events do not remount it.
        if (this.selected === NEW) {
            if (!this.detail.contains(this.form.element)) this.detail.replaceChildren(this.form.element);
            return;
        }

        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
        const focusedTask = previous?.closest<HTMLElement>('[data-team-task]')?.dataset.teamTask;
        const focusLabel = this.detail.contains(previous || null) ? previous?.textContent : undefined;
        const expanded = [...this.detail.querySelectorAll<HTMLDetailsElement>('.team-result[open]')]
            .map(item => item.closest<HTMLElement>('[data-team-task]')?.dataset.teamTask);

        if (this.selected === PENDING && this.pending) {
            this.detail.replaceChildren(this.pendingView(this.pending));
        } else {
            const snapshot = this.state.snapshots.get(this.selected);
            if (!snapshot) {
                const label = this.selected ? translate('team_workspace_loading_run')
                    : this.projectRouting ? translate('team_workspace_team_runs_appear_here_after_the_lead')
                        : translate('team_workspace_select_a_run_or_create_a_new');
                this.detail.replaceChildren(node('p', 'team-placeholder', label));
                return;
            }

            this.detail.replaceChildren(renderRun(snapshot, this.roster, {
                decide: (run, approve) => void this.command(run.id, () => this.binding.DecideTeamRun({ runId: run.id, revision: run.revision, approve, key: key() })),
                cancelRun: run => void this.command(run.id, () => this.binding.CancelTeamRun({ runId: run.id, key: key() })),
                cancelTask: task => void this.command(task.runId, () => this.binding.CancelTeamTask({ taskId: task.id, key: key() })),
                retryTask: task => void this.command(task.runId, () => this.binding.RetryTeamTask({ taskId: task.id, key: key() })),
                resume: run => void this.command(run.id, () => this.binding.ResumeTeamRun!(run.id)),
                report: run => void this.command(run.id, () => this.binding.RequestTeamReport!({ runId: run.id, key: key() })),
                openSession: id => this.openSession(id),
                canResume: typeof this.binding.ResumeTeamRun === 'function',
                canReport: typeof this.binding.RequestTeamReport === 'function',
                canStopReport: typeof this.binding.CancelTeamReport === 'function',
                reportRunning: run => !!run.reportSessionId && this.sessionStatuses.get(run.reportSessionId) === 'running',
                stopReport: run => void this.command(run.id, () => this.binding.CancelTeamReport!(run.id)),
                busy: this.busy, edit: this.edit, revision: this.revision,
            }));
        }

        for (const id of expanded) {
            if (id) {
                const details = this.detail.querySelector<HTMLDetailsElement>('[data-team-task="' + CSS.escape(id) + '"] .team-result');
                if (details) details.open = true;
            }
        }
        if (focusLabel) {
            const scope = focusedTask ? this.detail.querySelector('[data-team-task="' + CSS.escape(focusedTask) + '"]') : this.detail;
            [...(scope?.querySelectorAll<HTMLButtonElement>('button') || [])]
                .find(item => item.textContent === focusLabel && !item.disabled)?.focus({ preventScroll: true });
        }
    }

    private pendingView(request: PlanRequest): HTMLElement {
        const view = node('article', 'team-run-detail');
        const heading = node('header', 'team-run-header');
        heading.append(statusBadge(request.status), node('h2', '', request.goal));
        if (request.status === 'running') heading.append(node('p', 'team-muted',
            translate('team_workspace_the_lead_is_preparing_the_plan_workers')));
        if (request.error) heading.append(node('p', 'team-task-error', request.error));
        const controls = node('div', 'team-actions');
        if (request.sessionId) controls.append(action(translate('team_workspace_lead_conversation'), () => this.openSession(request.sessionId)));
        if (request.status === 'running') controls.append(action(translate('team_workspace_stop_planning'), () => void this.cancelPlan(), false, this.busy));
        else controls.append(action(translate('team_workspace_new_run'), () => this.select(NEW), true));
        heading.append(controls);
        view.append(heading);
        return view;
    }

    private async requestPlan(input: PlanInput): Promise<void> {
        if (this.requested || this.pending?.status === 'running') return;

        this.requested = true;
        this.form.setBusy(true);
        this.render();
        this.setNotice('');
        try {
            this.pending = await this.binding.RequestTeamPlan(input);
            this.selected = PENDING;
            try { sessionStorage.setItem(PENDING_REQUEST, this.pending.id); } catch {}
            this.form.reset();
            this.render();
            await this.collect(this.pending.id);
        } catch (error) {
            this.fail(error);
        } finally {
            this.requested = false;
            this.form.setBusy(false);
            this.render();
        }
    }

    private async collect(id: string): Promise<void> {
        if (this.polling) return;

        this.polling = true;
        const epoch = this.planEpoch;
        let retry = false;
        window.clearTimeout(this.timer);
        try {
            const result = await this.binding.CollectTeamPlan(id);
            if (epoch === this.planEpoch) {
                this.handleProposal(result);
                retry = true;
            }
        } catch (error) {
            this.fail(error);
            // Request may have vanished after app restart. Do not ask the lead
            // to generate a new plan automatically.
            if (!this.pending) {
                this.selected = this.state.runs[0]?.id || NEW;
                try { sessionStorage.removeItem(PENDING_REQUEST); } catch {}
                this.render();
            }
        } finally {
            this.polling = false;
            if (retry && this.pending?.status === 'running') {
                this.timer = window.setTimeout(() => void this.collect(id), POLL_INTERVAL);
            }
        }
    }

    private handleProposal(result: ProposalResult): void {
        this.pending = result.request;
        if (result.snapshot) {
            this.state.accept(result.snapshot);
            if (this.selected === PENDING) this.selected = result.snapshot.run.id;
            this.pending = undefined;
        }
        if (!this.pending || this.pending.status !== 'running') {
            try { sessionStorage.removeItem(PENDING_REQUEST); } catch {}
        }
        this.render();
    }

    private async cancelPlan(): Promise<void> {
        if (!this.pending || this.busy) return;

        const id = this.pending.id;
        this.planEpoch++;
        window.clearTimeout(this.timer);
        this.busy = true;
        this.render();
        try {
            const stopped = await this.binding.CancelTeamPlan(id);
            // A simultaneous collect may have committed a plan. Refresh it rather
            // than overwriting that already-persisted snapshot with a stale request.
            if (this.pending?.id === id) this.pending = stopped;
            if (stopped.status !== 'running') {
                window.clearTimeout(this.timer);
                try { sessionStorage.removeItem(PENDING_REQUEST); } catch {}
            }
            await this.state.refreshList();
        } catch (error) {
            this.fail(error);
        } finally {
            this.busy = false;
            if (this.pending?.status === 'running') this.timer = window.setTimeout(() => void this.collect(id), POLL_INTERVAL);
            this.render();
        }
    }

    private async command(runId: string, execute: () => Promise<TeamSnapshot | void>): Promise<void> {
        if (this.busy) return;

        this.busy = true;
        this.setNotice('');
        this.render();
        try {
            await this.state.afterCommand(runId, await execute());
        } catch (error) {
            this.fail(error);
            try { await this.state.load(runId); } catch {}
        } finally {
            this.busy = false;
            this.render();
        }
    }

    private openSession(id: string): void {
        if (!id) return;
        this.close();
        this.hooks.openSession(id);
    }

    private setNotice(message: string): void {
        this.notice.hidden = !message;
        this.notice.textContent = message;
    }

    private fail(error: unknown): void {
        this.setNotice(errorText(error));
    }
}

export function installTeamWorkspace(hooks: Hooks): TeamWorkspace | undefined {
    const binding = teamBinding();
    return binding ? new TeamWorkspace(binding, hooks) : undefined;
}
