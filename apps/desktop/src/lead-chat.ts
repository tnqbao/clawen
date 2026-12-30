import { translate } from './i18n.js';
import { errorText, providerAvailable, type AgentIdentity, type Provider, type RuntimeBinding } from './runtime-client.js';
import type { StoredAgent, StoredWorkspace } from './roster-client.js';
import { setupElement as node } from './setup-elements.js';
import { key, subscribeToTeam, teamBinding, getTeamSnapshots, LEAD_PAGE_SIZE, type PlanRequest, type TeamBinding, type TeamRun, type TeamSnapshot, type TeamTask, type LeadPage } from './team-client.js';
import { action, statusBadge } from './team-view.js';
import { TeamRevision } from './team-revision.js';
import { renderMarkdown } from './runtime-markdown.js';
import { teamProjectWorkspace, eligibleCoordinator, eligibleWorker } from './team-form.js';

type ProjectAgent = StoredAgent & { role?: string; skillIds?: string[] };
type ProjectRun = TeamRun & { sourceSessionId?: string };
type ProjectTask = TeamTask & { workerRole?: string; requiredSkillIds?: string[]; assignmentReason?: string };
interface LeadBinding extends TeamBinding {
    ListProjectAgents(projectId: string): Promise<ProjectAgent[]>;
    RequestProjectPlan(input: { leadAgentId: string; workspaceId: string; goal: string; sourceSessionId: string; autoDispatchReadOnly: boolean; conversationReply: boolean }): Promise<PlanRequest>;
}
type Pending = { id: string; goal: string; sessionId: string; request?: PlanRequest; error?: string; autoDispatchReadOnly?: boolean; noDelegation?: boolean };
export type CollaborationMode = 'direct' | 'team' | 'auto';
type Mode = CollaborationMode;
interface Context {
    tabId: string;
    sessionId: string;
    agent: AgentIdentity;
    workspace?: StoredWorkspace;
    workingDir?: string;
    providers: Provider[];
    selectedProvider: string;
    managed?: boolean;
    teamSource?: boolean;
}
interface ModeState { visible: boolean; mode: Mode; eligible: boolean; hint: string; count: number; setup?: 'project' | 'team' | 'provider' }

const PENDING_KEY = 'clawen.lead.pending.v1';
const POLL_MS = 900;
const ANSWER_POLL_MS = 250;
const INLINE_RESULT_MAX_CHARS = 240;
const UNFINISHED_FORK_RUN_STATUSES = new Set<TeamRun['status']>(['proposed', 'queued', 'running', 'waiting-approval', 'interrupted', 'blocked']);
function unfinishedForkRun(run: TeamRun): boolean {
    return UNFINISHED_FORK_RUN_STATUSES.has(run.status) || (run.status === 'failed' && !run.reportSessionId);
}
const roleLabel = (role: string): string => ({
    lead: translate('lead_chat_planning'), design: translate('lead_chat_design'), code: translate('lead_chat_code'),
    research: translate('lead_chat_research'), qa: 'QA', media: translate('lead_chat_media'), general: translate('lead_chat_general'),
})[role] || role;

export class LeadChat {
    private readonly binding?: LeadBinding;
    private readonly revision: TeamRevision;
    private roster = new Map<string, ProjectAgent[] | null>();
    private rosterErrors = new Map<string, string>();
    private rosterGeneration = 0;
    private modes = new Map<string, { agentId: string; workspaceId?: string; mode: Mode }>();
    private pending = new Map<string, Pending>();
    private runs: ProjectRun[] = [];
    private snapshots = new Map<string, TeamSnapshot>();
    private visible = new Set<string>();
    private busy = new Set<string>();
    private expandedTasks = new Set<string>();
    private expandedRuns = new Set<string>();
    private dirty = new Map<string, number>();
    private pages = new Map<string, LeadPage>();
    private offsets = new Map<string, number>();
    private rerun = false;
    private retriedRefresh = false;
    private notice = new Map<string, string>();
    private refreshing = false;
    private scheduled = false;

    constructor(
        runtime: RuntimeBinding,
        private readonly changed: () => void,
        private readonly open: (id: string) => void,
        private readonly notify: (message: string) => void,
        private readonly stageDirect: (sessionId: string, goal: string) => boolean,
        private readonly sourceUpdated: (sessionId: string) => Promise<void> = async () => {},
    ) {
        const binding = runtime as LeadBinding;
        this.revision = new TeamRevision(binding, { accept: snapshot => { this.accept(snapshot); this.schedule(); }, changed: this.changed });
        if (teamBinding() && typeof binding.ListProjectAgents === 'function' && typeof binding.RequestProjectPlan === 'function') this.binding = binding;
    }

    start(): void {
        if (!this.binding) return;

        try {
            const stored = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]') as Pending[];
            for (const pending of stored) {
                if (pending.id && pending.sessionId) this.pending.set(pending.sessionId, pending);
            }
        } catch {}
        subscribeToTeam(event => {
            if (!event?.runId || !Number.isSafeInteger(event.sequence) || event.sequence <= 0) return;
            this.dirty.set(event.runId, Math.max(event.sequence, this.dirty.get(event.runId) || 0));
            this.schedule();
        });
        void this.refresh();
        this.pending.forEach(item => { if (!item.noDelegation) void this.collect(item); });
    }

    invalidateRoster(): void {
        this.rosterGeneration++;
        this.roster.clear();
        this.rosterErrors.clear();
    }

    private loadRoster(projectId: string): void {
        if (!this.binding || this.roster.has(projectId)) return;

        this.roster.set(projectId, null);
        const generation = this.rosterGeneration;
        void this.binding.ListProjectAgents(projectId).then(agents => {
            if (generation !== this.rosterGeneration) return;
            this.roster.set(projectId, agents || []);
            this.rosterErrors.delete(projectId);
        }).catch(error => {
            if (generation !== this.rosterGeneration) return;
            this.roster.set(projectId, []);
            this.rosterErrors.set(projectId, errorText(error));
        }).finally(this.changed);
    }

    mode(context: Context): ModeState {
        const { tabId, agent, workspace, providers } = context;
        if (!this.binding || context.managed || !agent.id) return { visible: false, mode: 'direct', eligible: false, hint: '', count: 0 };

        const projectId = workspace?.projectId || '';
        if (projectId) this.loadRoster(projectId);

        const members = projectId ? this.roster.get(projectId) : undefined;
        const available = Array.isArray(members) ? members.filter(member =>
            member.id !== agent.id && eligibleWorker(member) && providerAvailable(providers.find(provider => provider.id === member.provider))) : [];
        const coordinatorMember = Array.isArray(members) && members.some(member => member.id === agent.id && eligibleCoordinator(member));
        const normalWorkspace = teamProjectWorkspace(workspace);
        const eligible = normalWorkspace && !!projectId && !!coordinatorMember && available.length > 0
            && providerAvailable(providers.find(provider => provider.id === context.selectedProvider));
        let setup: ModeState['setup'];
        let hint = translate('lead_chat_this_agent_selects_teammates_by_skill_review');
        if (!normalWorkspace || !projectId) {
            setup = 'project';
            hint = translate('lead_chat_choose_a_project_folder_where_the_team');
        } else if (this.rosterErrors.has(projectId)) {
            setup = 'team';
            hint = this.rosterErrors.get(projectId)!;
        } else if (members === null || members === undefined) {
            hint = translate('lead_chat_finding_your_project_team');
        } else if (!coordinatorMember || !available.length) {
            setup = 'team';
            hint = translate('lead_chat_add_this_agent_and_another_available_agent');
        } else if (!eligible) {
            setup = 'provider';
            hint = translate('lead_chat_connect_a_provider_for_this_agent');
        }
        const mode = this.selectedMode(tabId, agent.id, workspace?.id)
            || (this.pending.has(context.sessionId)
                ? (this.pending.get(context.sessionId)?.autoDispatchReadOnly ? 'auto' : 'team')
                : eligible ? 'auto' : 'direct');
        return { visible: true, mode, eligible, hint, count: available.length, setup };
    }

    selectedMode(tabId: string, agentId: string, workspaceId?: string): Mode | undefined {
        const selected = this.modes.get(tabId);
        return selected?.agentId === agentId && selected.workspaceId === workspaceId ? selected.mode : undefined;
    }

    teamSessionIds(): Set<string> {
        const ids = new Set(this.pending.keys());
        for (const run of this.runs) if (run.sourceSessionId) ids.add(run.sourceSessionId);
        return ids;
    }

    setMode(context: Context, mode: Mode): void {
        this.modes.set(context.tabId, { agentId: context.agent.id, workspaceId: context.workspace?.id, mode });
    }

    renderMode(target: HTMLElement, context: Context, locked: boolean): ModeState {
        const state = this.mode(context);
        target.hidden = !state.visible;
        if (!state.visible) {
            const menu = target.querySelector<HTMLDetailsElement>('.collaboration-menu');
            if (menu) menu.open = false;
            return state;
        }

        const signature = JSON.stringify([context.tabId, context.agent.id, context.workspace?.id, context.selectedProvider,
            state.mode, state.eligible, state.hint, state.setup, state.count, locked]);
        if (target.dataset.modeSignature === signature && target.firstElementChild) return state;
        target.dataset.modeSignature = signature;

        const menu = node('details', 'pane-menu collaboration-menu');
        const previous = target.querySelector<HTMLDetailsElement>('.collaboration-menu');
        menu.open = !!previous?.open && !locked;
        const captions: Record<Mode, string> = {
            direct: translate('lead_chat_direct'), team: translate('lead_chat_team'), auto: translate('lead_chat_auto'),
        };
        const hints: Record<Mode, string> = {
            direct: translate('lead_chat_chat_with_this_agent_only'),
            team: translate('lead_chat_review_the_plan_before_teammates_start'),
            auto: translate('lead_chat_auto_dispatch_eligible_read_only_tasks_other'),
        };
        const summary = node('summary', 'collaboration-summary');
        summary.dataset.mode = state.mode;
        summary.setAttribute('aria-label', translate('lead_chat_collaboration_mode'));
        summary.title = hints[state.mode];
        summary.append(node('span', '', captions[state.mode]));
        const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        chevron.setAttribute('viewBox', '0 0 20 20');
        chevron.setAttribute('class', 'control-chevron');
        chevron.setAttribute('aria-hidden', 'true');
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        line.setAttribute('d', 'm5 8 5 5 5-5');
        chevron.append(line);
        summary.append(chevron);
        if (locked) {
            summary.setAttribute('aria-disabled', 'true');
            summary.addEventListener('click', event => event.preventDefault());
        }
        const options = node('div', 'pane-options collaboration-options');
        for (const mode of ['direct', 'team', 'auto'] as const) {
            const caption = mode === 'auto' ? translate('lead_chat_auto_read_only') : captions[mode];
            const button = action(caption, () => {
                menu.open = false;
                this.setMode(context, mode);
                this.changed();
                target.querySelector<HTMLElement>('.collaboration-summary')?.focus();
            }, false, locked);
            button.classList.add('collaboration-option');
            button.dataset.collaborationMode = mode;
            button.setAttribute('aria-pressed', String(state.mode === mode));
            button.setAttribute('aria-label', caption);
            button.append(node('small', '', hints[mode]));
            options.append(button);
        }
        menu.append(summary, options);
        const label = node('span', 'lead-mode-copy');
        label.hidden = state.mode === 'direct' || state.eligible;
        label.title = state.hint;
        if (!label.hidden && state.setup) {
            const setup = state.setup;
            const caption = setup === 'project' ? translate('lead_chat_set_up_project') : setup === 'team' ? translate('lead_chat_set_up_team') : translate('lead_chat_connect_provider');
            const button = action(caption, () => {
                if (setup === 'provider') window.dispatchEvent(new CustomEvent('clawen:open-settings', { detail: { section: 'providers' } }));
                else window.dispatchEvent(new CustomEvent('clawen:manage-projects', {
                    detail: { projectId: context.workspace?.projectId, projectFolder: context.workspace?.path || context.workingDir || undefined, agentId: context.agent.id },
                }));
            });
            button.title = state.hint;
            label.append(button);
        } else if (!label.hidden) label.textContent = state.hint;
        target.replaceChildren(menu, label);
        return state;
    }

    planning(sessionId: string): boolean {
        const pending = this.pending.get(sessionId);
        return !!pending && !pending.noDelegation && !pending.error && (!pending.request || pending.request.status === 'running' || pending.request.reportPending === true);
    }

    hasUnfinishedRun(sessionId: string): boolean {
        if (!sessionId) return false;

        return this.runs.some(run => run.sourceSessionId === sessionId && unfinishedForkRun(run));
    }

    async request(context: Context, goal: string, autoDispatchReadOnly = false): Promise<void> {
        if (!this.binding || !context.workspace || !context.sessionId || !this.mode(context).eligible) {
            throw new Error(translate('lead_chat_choose_a_project_agent_and_available_teammates'));
        }

        this.offsets.set(context.sessionId, 0);
        const request = await this.binding.RequestProjectPlan({
            leadAgentId: context.agent.id, workspaceId: context.workspace.id, goal, sourceSessionId: context.sessionId, autoDispatchReadOnly, conversationReply: autoDispatchReadOnly,
        });
        const pending = { id: request.id, goal, sessionId: context.sessionId, request, autoDispatchReadOnly };
        this.pending.set(context.sessionId, pending);
        this.persist();
        this.changed();
        void this.collect(pending);
    }

    private persist(): void {
        try {
            localStorage.setItem(PENDING_KEY, JSON.stringify([...this.pending.values()].filter(item => !item.error
                && (!item.request || item.request.status === 'running' || item.request.reportPending || item.noDelegation)).map(({ id, goal, sessionId, autoDispatchReadOnly, noDelegation }) => ({ id, goal, sessionId, autoDispatchReadOnly, noDelegation }))));
        } catch {}
    }

    private async collect(pending: Pending): Promise<void> {
        if (!this.binding || this.pending.get(pending.sessionId) !== pending) return;

        let updated = false;
        try {
            const result = await this.binding.CollectTeamPlan(pending.id);
            if (this.pending.get(pending.sessionId) !== pending) return;

            updated = JSON.stringify(pending.request) !== JSON.stringify(result.request);
            pending.request = result.request;
            pending.noDelegation = result.request.noDelegation === true;
            if (result.request.answerCommitted) {
                this.pending.delete(pending.sessionId);
                await this.sourceUpdated(pending.sessionId);
            } else if (result.snapshot) {
                const previous = this.snapshots.get(result.snapshot.run.id);
                const snapshotChanged = !previous || previous.lastSequence !== result.snapshot.lastSequence;
                if (snapshotChanged) {
                    this.accept(result.snapshot);
                    this.schedule();
                    updated = true;
                }
                if (!result.request.reportPending) {
                    this.pending.delete(pending.sessionId);
                    if (result.request.reportCommitted) await this.sourceUpdated(pending.sessionId);
                    if (result.request.reportError) this.notice.set(result.snapshot.run.id, errorText(result.request.reportError));
                }
            }
        } catch (error) {
            pending.error = errorText(error);
            updated = true;
        } finally {
            if (updated) {
                this.persist();
                this.changed();
            }
            if (this.planning(pending.sessionId)) {
                const delay = pending.autoDispatchReadOnly ? ANSWER_POLL_MS : POLL_MS;
                window.setTimeout(() => void this.collect(pending), delay);
            }
        }
    }

    private accept(snapshot: TeamSnapshot): void {
        const prior = this.snapshots.get(snapshot.run.id);
        if (prior && prior.lastSequence > snapshot.lastSequence) return;

        this.snapshots.set(snapshot.run.id, snapshot);
        this.runs = [...this.runs.filter(run => run.id !== snapshot.run.id), snapshot.run];
    }

    setVisible(sessionIds: string[]): void {
        const next = new Set(sessionIds);
        if (next.size === this.visible.size && [...next].every(id => this.visible.has(id))) return;

        this.visible = next;
        this.schedule();
    }

    private schedule(): void {
        if (this.scheduled || !this.binding) return;

        this.scheduled = true;
        window.setTimeout(() => {
            this.scheduled = false;
            void this.refresh();
        }, 100);
    }

    private async pageRuns(binding: LeadBinding): Promise<LeadPage[]> {
        const requests = [...this.visible].map(sessionId => ({ sessionId, offset: this.offsets.get(sessionId) || 0 }));
        if (!requests.length) return [];
        if (binding.ListLeadTeamRuns) return await binding.ListLeadTeamRuns(requests) || [];

        // Legacy fixture/older native bridge fallback, bounded locally.
        const runs = await binding.ListTeamRuns('') as ProjectRun[] || [];
        return requests.map(({ sessionId, offset }) => {
            const selected = runs.filter(run => run.sourceSessionId === sessionId)
                .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
            return { sessionId, runs: selected.slice(offset, offset + LEAD_PAGE_SIZE),
                hasMore: selected.length > offset + LEAD_PAGE_SIZE,
                planTranscript: runs.some(run => run.leadSessionId === sessionId) };
        });
    }

    private async refresh(): Promise<void> {
        if (!this.binding) return;
        if (this.refreshing) {
            this.rerun = true;
            return;
        }

        this.refreshing = true;
        try {
            const pages = await this.pageRuns(this.binding);
            this.pages = new Map(pages.map(page => [page.sessionId, page]));
            const visibleRuns = pages.flatMap(page => page.runs);
            const stale = visibleRuns.filter(run => this.dirty.has(run.id) || this.snapshots.get(run.id)?.run.updatedAt !== run.updatedAt
                || this.snapshots.get(run.id)?.run.revision !== run.revision);
            const snapshots = await getTeamSnapshots(this.binding, stale.map(run => run.id));
            for (const snapshot of snapshots) {
                this.accept(snapshot);
                const id = snapshot.run.id;
                // A shared in-flight read may predate this event. Clear only
                // once the durable sequence has reached the latest notification.
                const needed = this.dirty.get(id);
                if (needed !== undefined && (this.snapshots.get(id)?.lastSequence || 0) >= needed) this.dirty.delete(id);
                else if (needed !== undefined) this.rerun = true;
            }

            // Bound cached history to the currently displayed pages.
            this.runs = visibleRuns.map(run => this.snapshots.get(run.id)?.run || run);
            const visibleIDs = new Set(this.runs.map(run => run.id));
            for (const id of this.snapshots.keys()) {
                if (!visibleIDs.has(id) && !this.busy.has(id)) this.snapshots.delete(id);
            }
            for (const id of this.dirty.keys()) {
                if (!visibleIDs.has(id)) this.dirty.delete(id);
            }
            this.retriedRefresh = false;
            this.changed();
        } catch (error) {
            this.notify(errorText(error));
            if (!this.retriedRefresh) {
                this.retriedRefresh = true;
                window.setTimeout(() => this.schedule(), 500);
            }
        } finally {
            this.refreshing = false;
            if (this.rerun) {
                this.rerun = false;
                this.schedule();
            }
        }
    }

    private page(sessionId: string, direction: number): void {
        const old = this.offsets.get(sessionId) || 0;
        this.offsets.set(sessionId, Math.max(0, old + direction * LEAD_PAGE_SIZE));
        this.schedule();
    }

    private async command(id: string, execute: () => Promise<TeamSnapshot | void>): Promise<void> {
        if (!this.binding || this.busy.has(id)) return;

        this.busy.add(id);
        this.notice.delete(id);
        this.changed();
        try {
            const snapshot = await execute();
            if (snapshot) this.accept(snapshot);
            else this.accept((await getTeamSnapshots(this.binding, [id]))[0]);
        } catch (error) {
            this.notice.set(id, errorText(error));
        } finally {
            this.busy.delete(id);
            this.changed();
            this.schedule();
        }
    }

    private async stop(pending: Pending): Promise<void> {
        if (!this.binding) return;

        try {
            pending.request = await this.binding.CancelTeamPlan(pending.id);
        } catch (error) {
            this.notify(errorText(error));
        } finally {
            this.persist();
            this.changed();
            this.schedule();
        }
    }

    isPlanTranscript(sessionId: string, managed = false): boolean {
        if (sessionId && managed && !this.pages.has(sessionId)) return true;

        return !!sessionId && (!!this.pages.get(sessionId)?.planTranscript || this.runs.some(run => run.leadSessionId === sessionId)
            || [...this.pending.values()].some(item => item.request?.sessionId === sessionId));
    }

    render(transcript: HTMLElement, sessionId: string, agents: AgentIdentity[]): void {
        if (!this.binding || !sessionId) return;

        const runs = this.runs.filter(run => run.sourceSessionId === sessionId)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const pending = this.pending.get(sessionId);
        const page = this.pages.get(sessionId);
        if (!runs.length && !pending && !page?.hasMore && !this.offsets.get(sessionId)) return;

        const inner = transcript.querySelector('.transcript-inner');
        if (!inner) return;

        const stick = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
        inner.querySelector('.runtime-welcome')?.remove();
        if (page?.hasMore || this.offsets.get(sessionId)) {
            const navigation = node('div', 'lead-history-navigation');
            if (page?.hasMore) navigation.append(action(translate('lead_chat_earlier_team_plans'), () => this.page(sessionId, 1)));
            if (this.offsets.get(sessionId)) navigation.append(action(translate('lead_chat_newer_team_plans'), () => this.page(sessionId, -1)));
            inner.append(navigation);
        }
        const visibleTurns = new Set([...inner.querySelectorAll<HTMLElement>('[data-role="user"][data-turn-id]')].map(item => item.dataset.turnId));
        for (const run of runs) {
            const snapshot = this.snapshots.get(run.id);
            if (!snapshot) continue;

            const reportInSource = !!run.reportTurnId && visibleTurns.has('coordinator-' + run.reportTurnId);
            if (!reportInSource) inner.append(this.goal(run.goal));
            const autoReportPending = pending?.request?.runId === run.id && pending.request.reportPending === true;
            inner.append(this.card(snapshot, agents, autoReportPending, reportInSource));
        }
        const report = pending?.request?.reportPending;
        if (pending && report && pending.request?.reportStatus === 'running') {
            const card = node('article', 'lead-plan-card');
            const header = node('header', 'lead-plan-heading');
            header.append(node('strong', '', translate('lead_chat_synthesizing_results')), statusBadge('running'));
            card.append(header);
            this.appendPreview(card, pending.request.reportPreview);
            card.append(action(translate('team_view_stop_report'), () => void this.stop(pending)));
            inner.append(card);
        } else if (pending && !report) {
            const status = pending.noDelegation ? 'completed' : pending.request?.status || 'running';
            const card = node('article', 'lead-plan-card');
            const header = node('header', 'lead-plan-heading');
            header.append(node('strong', '', translate('lead_chat_team_plan')), statusBadge(pending.error ? 'failed' : status));
            const noDelegation = !!pending.noDelegation;
            card.append(header, node('p', '', pending.error || (pending.request?.error ? errorText(pending.request.error) : "") || (noDelegation
                ? translate('lead_chat_no_teammate_was_needed_you_can_continue')
                : pending.autoDispatchReadOnly
                ? translate('lead_chat_answering_or_coordinating')
                : translate('lead_chat_preparing_assignments_workers_have_not_started'))));
            if (this.planning(sessionId)) {
                if (pending.autoDispatchReadOnly) this.appendPreview(card, pending.request?.answerPreview);
                card.append(action(translate('lead_chat_stop_planning'), () => void this.stop(pending)));
            }
            if (noDelegation) card.append(action(translate('lead_chat_continue_directly'), () => {
                if (!this.stageDirect(sessionId, pending.goal)) return;
                this.pending.delete(sessionId);
                this.persist();
                this.changed();
            }));
            if (!runs.some(run => run.id === pending.request?.runId)) inner.append(this.goal(pending.goal));
            inner.append(card);
        }
        if (stick) transcript.scrollTop = transcript.scrollHeight;
    }

    private appendPreview(card: HTMLElement, preview?: string): void {
        if (!preview) return;

        const answer = node('div', 'runtime-content lead-answer-preview');
        renderMarkdown(answer, preview);
        card.append(answer);
    }

    private goal(goal: string): HTMLElement {
        const item = node('article', 'runtime-message user-message');
        item.append(node('div', 'runtime-content', goal));
        return item;
    }

    private card(snapshot: TeamSnapshot, agents: AgentIdentity[], autoReportPending: boolean, reportInSource: boolean): HTMLElement {
        const run = snapshot.run;
        const tasks = snapshot.tasks || [];
        const completed = tasks.filter(task => ['completed', 'report-ready', 'acknowledged'].includes(task.status)).length;
        const collapseActivity = (reportInSource || autoReportPending) && run.status === 'completed' && tasks.length > 0 && completed === tasks.length
            && !tasks.some(task => task.skipped || task.error) && !this.notice.has(run.id);
        const card = collapseActivity
            ? node('details', 'lead-plan-card lead-plan-activity')
            : node('article', 'lead-plan-card');
        const title = translate(run.status === 'proposed' ? 'lead_chat_team_plan' : 'lead_chat_agent_activity');
        if (card instanceof HTMLDetailsElement) {
            const summary = node('summary', 'lead-plan-heading lead-activity-summary');
            summary.append(node('strong', '', title), node('small', '', completed + '/' + tasks.length + translate('lead_chat_completed')));
            card.open = this.expandedRuns.has(run.id);
            summary.addEventListener('click', () => {
                if (card.open) this.expandedRuns.delete(run.id);
                else this.expandedRuns.add(run.id);
            });
            card.append(summary);
        } else {
            const header = node('header', 'lead-plan-heading');
            header.append(node('strong', '', title), statusBadge(run.status));
            card.append(header);
        }

        const attempts = new Map<string, NonNullable<TeamSnapshot['attempts']>[number]>();
        for (const attempt of snapshot.attempts || []) {
            if ((attempts.get(attempt.taskId)?.number || 0) <= attempt.number) attempts.set(attempt.taskId, attempt);
        }
        if (run.status === 'proposed') card.append(node('p', 'lead-plan-review', translate('lead_chat_review_these_assignments_nothing_starts_until_you')));
        else {
            const progress = node('div', 'lead-plan-progress');
            const meter = node('progress');
            meter.max = Math.max(tasks.length, 1);
            meter.value = completed;
            meter.setAttribute('aria-label', translate('lead_chat_assignments_completed'));
            progress.append(meter, node('small', '', completed + '/' + tasks.length + translate('lead_chat_completed')));
            card.append(progress);
        }
        const names = new Map(agents.map(agent => [agent.id, agent]));
        const goals = new Map(tasks.map(task => [task.id, task.goal]));
        const name = (id: string) => names.get(id)?.name || translate('lead_chat_unavailable_agent');
        card.insertBefore(node('small', 'lead-plan-coordinator', translate('lead_chat_coordinator') + name(run.leadAgentId)), card.firstChild?.nextSibling || null);
        const revisionPanel = this.revision.panel(snapshot);
        const busy = this.busy.has(run.id) || this.revision.editing(run.id);
        for (const [index, task] of (tasks as ProjectTask[]).entries()) {
            const row = node('section', 'lead-plan-task');
            const worker = names.get(task.workerAgentId);
            const heading = node('div', 'lead-plan-heading');
            const person = node('div', 'lead-plan-person');
            const image = node('img');
            image.src = 'avatars/' + (worker?.avatar || 'black') + '.png';
            image.alt = '';
            person.append(node('span', 'lead-plan-number', String(index + 1)), image, node('strong', '', worker?.name || translate('lead_chat_unavailable_agent')));
            heading.append(person, statusBadge(task.status));
            row.append(heading, node('p', 'lead-plan-goal', task.goal));
            const detail = node('details', 'lead-plan-detail');
            detail.open = this.expandedTasks.has(task.id);
            detail.addEventListener('toggle', () => {
                if (detail.open) this.expandedTasks.add(task.id);
                else this.expandedTasks.delete(task.id);
            });
            const resultText = task.result || '';
            const hasResult = !!resultText && ['completed', 'report-ready', 'acknowledged'].includes(task.status);
            detail.append(node('summary', '', translate(hasResult ? 'lead_chat_work_details' : 'lead_chat_assignment_details')));
            const deliverable = node('small', '', translate('lead_chat_expected_result') + task.deliverable);
            (run.status === 'proposed' ? row : detail).append(deliverable);
            const badges = [task.workerRole && roleLabel(task.workerRole), ...(task.requiredSkillIds || []).map(skill => skill.replace(/-/g, ' '))].filter(Boolean);
            if (badges.length) detail.append(node('div', 'lead-plan-skill', badges.join(' · ')));
            if (task.assignmentReason) detail.append(node('small', '', task.assignmentReason));
            if (task.dependencies?.length) detail.append(node('small', '', translate('lead_chat_after') + task.dependencies.map(id => goals.get(id) || id).join(' · ')));
            row.append(detail);
            const attempt = attempts.get(task.id);
            if (attempt?.sessionId) detail.append(action(translate('lead_chat_conversation'), () => this.open(attempt.sessionId)));
            if (task.skipped) row.append(node('small', '', translate('lead_chat_skipped') + (task.skipReason || '')));
            const skip = this.revision.skip(snapshot, task, busy);
            if (skip) row.append(skip);
            if (task.error) row.append(node('p', 'team-task-error', errorText(task.error)));
            if (hasResult) {
                const result = node('section', 'lead-worker-result');
                result.append(node('small', 'team-muted', translate('lead_chat_worker_result')));
                const content = node('div', 'runtime-content');
                renderMarkdown(content, resultText);
                result.append(content);
                const concise = !autoReportPending && !reportInSource && resultText.length <= INLINE_RESULT_MAX_CHARS
                    && !resultText.includes('```') && !resultText.includes('~~~');
                (concise ? row : detail).append(result);
            }
            card.append(row);
        }
        const controls = node('div', 'team-actions');
        if (revisionPanel) card.append(revisionPanel);
        const history = this.revision.history(snapshot, name);
        if (history) card.append(history);
        const decide = (approve: boolean) => void this.command(run.id, () =>
            this.binding!.DecideTeamRun({ runId: run.id, revision: run.revision, approve, key: key() }));
        if (['queued', 'running', 'waiting-approval', 'blocked'].includes(run.status)) {
            controls.append(action(translate('lead_chat_stop_team_run'), () => void this.command(run.id, () =>
                this.binding!.CancelTeamRun({ runId: run.id, key: key() })), false, busy));
        }
        if (run.status === 'proposed') {
            const revise = this.revision.control(snapshot, name, busy);
            if (revise) controls.append(revise);
            controls.append(action(translate('lead_chat_approve_plan'), () => decide(true), true, busy),
                action(translate('lead_chat_reject'), () => decide(false), false, busy));
        }
        if (['completed', 'failed', 'interrupted', 'report-ready'].includes(run.status) && this.binding?.RequestTeamReport && !run.reportSessionId && !autoReportPending) {
            controls.append(action(translate('lead_chat_optional_report'), () => void this.command(run.id, () =>
                this.binding!.RequestTeamReport!({ runId: run.id, key: key() })), true, busy));
        }
        if (run.reportSessionId) controls.append(action(translate('lead_chat_report_conversation'), () => this.open(run.reportSessionId!)));
        controls.append(action(translate('lead_chat_task_details'), () => window.dispatchEvent(new CustomEvent('clawen:open-team-tasks', { detail: { runId: run.id } }))));
        if (this.notice.has(run.id)) card.append(node('p', 'team-task-error', this.notice.get(run.id)!));

        card.append(controls);
        return card;
    }
}
