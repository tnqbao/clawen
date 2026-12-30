import { translateFor } from './i18n.js';

export type TeamTaskStatus = 'proposed' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'rejected' | 'waiting-approval' | 'blocked' | 'report-ready' | 'acknowledged';

export interface OfficeTeamTask {
    id: string;
    runId: string;
    leadId: string;
    workerId: string;
    status: TeamTaskStatus;
    attemptId: string;
}

export interface OfficeTeamEvent {
    sequence: number;
    runId: string;
    taskId: string;
    attemptId: string;
    kind: string;
    status: TeamTaskStatus;
}

// This is intentionally a presentation-only projection: no goals, prompts,
// provider credentials, paths, artifacts, result text, or command arguments.
export interface OfficeTeamState {
    sequence: number;
    tasks: OfficeTeamTask[];
    events: OfficeTeamEvent[];
}

export interface OfficeCoordinationProgress {
    total: number;
    running: number;
    pending: number;
    waiting: number;
    completed: number;
    failed: number;
}

interface OfficeAgentState {
    present: boolean;
    running: boolean;
    status: TeamTaskStatus | null;
    coordination: OfficeCoordinationProgress | null;
}

function emptyAgent(): OfficeAgentState {
    return { present: false, running: false, status: null, coordination: null };
}

function emptyProgress(): OfficeCoordinationProgress {
    return { total: 0, running: 0, pending: 0, waiting: 0, completed: 0, failed: 0 };
}

export function officeCoordinationLabel(progress: OfficeCoordinationProgress, language: 'en' | 'vi'): string {
    const finished = progress.completed + progress.failed;
    return translateFor(language, 'office_window_client_coordination_progress', { finished, total: progress.total });
}

export interface OfficeCue {
    sequence: number;
    taskId: string;
    attemptId: string;
    kind: 'dispatch' | 'report';
    outcome: TeamTaskStatus;
    source: string;
    receiver: string;
}

const TASK_LIMIT = 512;
const EVENT_LIMIT = 192;
const CUE_LIMIT = 24;
const TEXT_LIMIT = 128;
const statuses = new Set<string>([
    'proposed', 'queued', 'running', 'completed', 'failed', 'cancelled', 'interrupted',
    'rejected', 'waiting-approval', 'blocked', 'report-ready', 'acknowledged',
]);
const active = new Set<TeamTaskStatus>(['queued', 'running', 'waiting-approval', 'blocked', 'report-ready']);
const dispatchable = new Set<TeamTaskStatus>(['queued', 'running', 'waiting-approval', 'blocked']);
const success = new Set<TeamTaskStatus>(['completed', 'report-ready', 'acknowledged']);
const failure = new Set<TeamTaskStatus>(['failed', 'cancelled', 'interrupted']);

function object(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function id(value: unknown, optional = false): value is string {
    return typeof value === 'string' && value.length <= TEXT_LIMIT && (optional || value.length > 0);
}

function sequence(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function status(value: unknown): value is TeamTaskStatus {
    return typeof value === 'string' && statuses.has(value);
}

export function normalizeOfficeTeamState(value: unknown): OfficeTeamState | null {
    const state = object(value);
    if (!state || !sequence(state.sequence) || !Array.isArray(state.tasks) || !Array.isArray(state.events) ||
        state.tasks.length > TASK_LIMIT || state.events.length > EVENT_LIMIT) return null;

    const tasks: OfficeTeamTask[] = [];
    const taskIds = new Set<string>();
    for (const entry of state.tasks) {
        const task = object(entry);
        if (!task || !id(task.id) || taskIds.has(task.id) || !id(task.runId) || !id(task.leadId) ||
            !id(task.workerId) || task.leadId === task.workerId || !id(task.attemptId, true) || !status(task.status)) return null;
        taskIds.add(task.id);
        tasks.push({ id: task.id, runId: task.runId, leadId: task.leadId, workerId: task.workerId,
            status: task.status, attemptId: task.attemptId });
    }

    const events: OfficeTeamEvent[] = [];
    const eventSequences = new Set<number>();
    for (const entry of state.events) {
        const event = object(entry);
        if (!event || !sequence(event.sequence) || event.sequence < 1 || event.sequence > state.sequence ||
            eventSequences.has(event.sequence) || !id(event.runId) || !id(event.taskId, true) ||
            !id(event.attemptId, true) || !id(event.kind) || !status(event.status)) return null;
        eventSequences.add(event.sequence);
        events.push({ sequence: event.sequence, runId: event.runId, taskId: event.taskId,
            attemptId: event.attemptId, kind: event.kind, status: event.status });
    }

    events.sort((a, b) => a.sequence - b.sequence);
    return { sequence: state.sequence, tasks, events };
}

function reportMatches(eventStatus: TeamTaskStatus, taskStatus: TeamTaskStatus): boolean {
    return success.has(eventStatus) ? success.has(taskStatus) : failure.has(eventStatus) && eventStatus === taskStatus;
}

export class OfficeTeamProjection {
    private cursor: number | null = null;
    private tasks = new Map<string, OfficeTeamTask>();
    private latestDispatch = new Map<string, number>();
    private pending: OfficeCue[] = [];
    private agents = new Map<string, OfficeAgentState>();

    // Live cues require a continuous ordered suffix. On startup, missed
    // events, hidden windows and redocking we only reconcile durable state.
    accept(value: unknown, animate: boolean): { accepted: boolean; reconcile: boolean } {
        const state = normalizeOfficeTeamState(value);
        if (!state || (this.cursor !== null && state.sequence < this.cursor)) return { accepted: false, reconcile: false };

        const prior = this.cursor;
        this.cursor = state.sequence;
        this.tasks = new Map(state.tasks.map(task => [task.id, task]));
        this.refreshAgents();
        for (const taskId of this.latestDispatch.keys()) {
            if (!this.tasks.has(taskId)) this.latestDispatch.delete(taskId);
        }

        const events = state.events.filter(event => prior !== null && event.sequence > prior);
        const continuous = prior !== null && (state.sequence === prior ||
            (events.length === state.sequence - prior && events.every((event, index) => event.sequence === prior + index + 1)));
        const reconcile = !animate || !continuous;
        if (reconcile) this.clear();

        if (reconcile || !events.length) {
            this.pending = this.pending.filter(cue => this.valid(cue));
            return { accepted: true, reconcile };
        }

        for (const event of events) {
            const task = this.tasks.get(event.taskId);
            if (!task || task.runId !== event.runId) continue;

            if (event.kind === 'task-queued' || event.kind === 'task-retried') {
                if (event.status !== 'queued') continue;
                this.latestDispatch.set(task.id, event.sequence);
                // Multiple transitions for the same task in a single batch
                // retain only the most recent dispatch cue.
                this.pending.push({sequence: event.sequence, taskId: task.id, attemptId: event.attemptId,
                    kind: 'dispatch', outcome: event.status, source: task.leadId, receiver: task.workerId});
            }

            if ((event.kind === 'attempt-finished' || event.kind === 'attempt-interrupted') &&
                event.attemptId && event.attemptId === task.attemptId && reportMatches(event.status, task.status)) {
                this.pending.push({sequence: event.sequence, taskId: task.id, attemptId: event.attemptId,
                    kind: 'report', outcome: event.status, source: task.workerId, receiver: task.leadId});
            }
        }

        this.pending = this.pending.filter(cue => this.valid(cue)).slice(-CUE_LIMIT);
        return { accepted: true, reconcile };
    }

    valid(cue: OfficeCue): boolean {
        const task = this.tasks.get(cue.taskId);
        if (!task || !cue.source || !cue.receiver) return false;

        if (cue.kind === 'report') {
            return task.attemptId === cue.attemptId && reportMatches(cue.outcome, task.status) &&
                task.workerId === cue.source && task.leadId === cue.receiver;
        }

        return this.latestDispatch.get(cue.taskId) === cue.sequence && dispatchable.has(task.status) &&
            task.leadId === cue.source && task.workerId === cue.receiver;
    }

    peek(): OfficeCue | undefined {
        this.pending = this.pending.filter(cue => this.valid(cue));
        return this.pending[0];
    }

    take(): OfficeCue | undefined {
        const cue = this.peek();
        if (cue) this.pending.shift();
        return cue;
    }

    clear(): boolean {
        const changed = this.pending.length > 0;
        this.pending = [];
        return changed;
    }

    private refreshAgents(): void {
        this.agents.clear();
        const activeRuns = new Set<string>();
        for (const task of this.tasks.values()) {
            if (active.has(task.status)) activeRuns.add(task.runId);
        }

        // Count only tasks belonging to currently active runs; archived runs
        // must not inflate a coordinator's progress or keep the office awake.
        for (const task of this.tasks.values()) {
            if (activeRuns.has(task.runId)) {
                const lead = this.agents.get(task.leadId) || emptyAgent();
                lead.present = true;
                const progress = lead.coordination ??= emptyProgress();
                progress.total++;
                if (task.status === 'running') progress.running++;
                else if (success.has(task.status)) progress.completed++;
                else if (failure.has(task.status) || task.status === 'rejected') progress.failed++;
                else if (task.status === 'blocked' || task.status === 'waiting-approval') progress.waiting++;
                else progress.pending++;
                this.agents.set(task.leadId, lead);
            }

            if (!active.has(task.status)) continue;

            const worker = this.agents.get(task.workerId) || emptyAgent();
            worker.present = true;
            worker.running ||= task.status === 'running';
            worker.status = worker.running ? 'running' : task.status;
            this.agents.set(task.workerId, worker);
        }
    }

    agent(id: string): OfficeAgentState {
        const agent = this.agents.get(id) || emptyAgent();
        return {...agent, present: agent.present || this.pending.some(cue => cue.source === id || cue.receiver === id)};
    }

    diagnostic(): {sequence: number | null; pending: number[]} {
        return {sequence: this.cursor, pending: this.pending.map(cue => cue.sequence)};
    }
}
