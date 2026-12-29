import { liveRun, getTeamSnapshots, TEAM_SNAPSHOT_BATCH_SIZE, subscribeToTeam, type TeamBinding, type TeamEvent, type TeamRun, type TeamSnapshot } from './team-client.js';

const OFFICE_EVENT = 'clawen:team-office-state';
const OFFICE_TASK_LIMIT = 512;
const OFFICE_EVENT_LIMIT = 192;

function sanitizedEvent(event: TeamEvent): TeamEvent | undefined {
    if (!event || !Number.isSafeInteger(event.sequence) || event.sequence <= 0
        || typeof event.runId !== 'string' || !event.runId
        || typeof event.kind !== 'string' || typeof event.status !== 'string') return;

    return { sequence: event.sequence, runId: event.runId, taskId: event.taskId || '',
        attemptId: event.attemptId || '', kind: event.kind, status: event.status };
}

export class TeamState {
    runs: TeamRun[] = [];
    snapshots = new Map<string, TeamSnapshot>();

    private sequence = 0;
    private queue: TeamEvent[] = [];
    private draining = false;
    private connected = false;
    private initializing = false;
    private listRevision = 0;

    constructor(
        private readonly binding: TeamBinding,
        private readonly change: () => void,
        private readonly failure: (error: unknown) => void,
    ) {}

    async start(): Promise<void> {
        this.initializing = true;
        this.connected = !!subscribeToTeam(event => this.receive(event));
        try {
            await this.refreshList();
        } finally {
            this.initializing = false;
            if (this.queue.length && !this.draining) void this.drain();
        }
    }

    async refreshList(): Promise<void> {
        const revision = ++this.listRevision;
        const runs = await this.binding.ListTeamRuns('') || [];
        if (revision !== this.listRevision) return;

        this.runs = runs.map(run => {
            const saved = this.snapshots.get(run.id);
            return saved && Date.parse(saved.run.updatedAt) >= Date.parse(run.updatedAt) ? saved.run : run;
        });

        // Old finished runs stay in the list; fetch details only for the active workspace
        // and on explicit selection. No per-archived-run startup requests.
        const live = this.runs.filter(run => liveRun(run.status));
        await this.loadMany(live.map(run => run.id));
        if (!this.draining && (this.initializing || !this.queue.length)) this.publish([]);
        this.change();
    }

    private async loadMany(ids: string[]): Promise<TeamSnapshot[]> {
        return (await getTeamSnapshots(this.binding, ids)).map(snapshot => this.accept(snapshot));
    }

    async load(runId: string): Promise<TeamSnapshot> {
        const [snapshot] = await getTeamSnapshots(this.binding, [runId]);
        return this.accept(snapshot);
    }

    async loadSelected(runId: string): Promise<TeamSnapshot> {
        const snapshot = await this.load(runId);
        if (!this.draining && !this.queue.length) this.publish([]);
        return snapshot;
    }

    accept(snapshot: TeamSnapshot): TeamSnapshot {
        const prior = this.snapshots.get(snapshot.run.id);
        if (prior && prior.lastSequence > snapshot.lastSequence) return prior;

        this.snapshots.set(snapshot.run.id, snapshot);
        const index = this.runs.findIndex(run => run.id === snapshot.run.id);
        if (index < 0) this.runs.unshift(snapshot.run);
        else this.runs[index] = snapshot.run;

        return snapshot;
    }

    async afterCommand(runId: string, snapshot?: TeamSnapshot | void): Promise<void> {
        if (snapshot?.run) this.accept(snapshot);
        else await this.load(runId);

        // Live events are authoritative for handoff cues. A command response can
        // update the state before an event, but it never invents a cue.
        if (!this.connected) this.publish([]);
        this.change();
    }

    private receive(event: TeamEvent): void {
        const safe = sanitizedEvent(event);
        if (!safe || safe.sequence <= this.sequence) return;

        this.queue.push(safe);
        if (!this.draining && !this.initializing) void this.drain();
    }

    private async drain(): Promise<void> {
        this.draining = true;

        try {
            while (this.queue.length) {
                const after = this.sequence;
                const events = this.queue.splice(0).filter(event => event.sequence > after);
                if (!events.length) continue;

                const ids = [...new Set(events.map(event => event.runId))];
                const snapshots = await this.loadMany(ids);
                // Pull committed suffixes with one batched query per bounded
                // chunk; snapshots cap the sequence accepted for each run.
                const cursors = new Map(snapshots.map(snapshot => [snapshot.run.id, snapshot.lastSequence]));
                try {
                    const committed: TeamEvent[] = [];
                    if (this.binding.TeamEventsBatch) {
                        for (let i = 0; i < ids.length; i += TEAM_SNAPSHOT_BATCH_SIZE) {
                            committed.push(...await this.binding.TeamEventsBatch(ids.slice(i, i + TEAM_SNAPSHOT_BATCH_SIZE), after) || []);
                        }
                    } else if (this.binding.TeamEvents) {
                        const suffixes = await Promise.all(ids.map(id => this.binding.TeamEvents!(id, after)));
                        suffixes.forEach(suffix => committed.push(...suffix || []));
                    }
                    for (const event of committed) {
                        const safe = sanitizedEvent(event);
                        if (safe && safe.sequence > after && safe.sequence <= (cursors.get(safe.runId) || 0)) events.push(safe);
                    }
                } catch {
                    // Emitted notifications still reconcile the snapshot.
                }

                // Include notifications received while the snapshot was loading
                // if their committed state is already represented by that load.
                this.queue = this.queue.filter(event => {
                    if (event.sequence <= (this.snapshots.get(event.runId)?.lastSequence || 0)) {
                        events.push(event);
                        return false;
                    }
                    return true;
                });
                this.publish(events);
                this.change();
            }
        } catch (error) {
            this.failure(error);
            // A later refresh or event reconciles the durable snapshot. Never
            // replay an animation for an event whose state could not be loaded.
        } finally {
            this.draining = false;
            if (this.queue.length) void this.drain();
        }
    }

    private publish(events: TeamEvent[]): void {
        const snapshots = [...this.snapshots.values()];
        const unique = new Map<number, TeamEvent>();
        for (const event of events) {
            if (event.sequence > this.sequence
                && (this.snapshots.get(event.runId)?.lastSequence || 0) >= event.sequence) unique.set(event.sequence, event);
        }
        const delivered = [...unique.values()].sort((left, right) => left.sequence - right.sequence).slice(-OFFICE_EVENT_LIMIT);

        // When reconnecting, the latest durable sequence is a snapshot watermark.
        // An older event must not animate a handoff after a new snapshot loaded.
        const watermark = Math.max(this.sequence, ...snapshots.map(snapshot => snapshot.lastSequence));
        const prioritized = [...snapshots].sort((left, right) => Number(liveRun(right.run.status)) - Number(liveRun(left.run.status))
            || right.lastSequence - left.lastSequence);
        const tasks = prioritized.flatMap(snapshot => (snapshot.tasks || []).map(task => {
            const attempts = (snapshot.attempts || []).filter(attempt => attempt.taskId === task.id);
            const latest = attempts.reduce<typeof attempts[number] | undefined>(
                (current, attempt) => !current || attempt.number > current.number ? attempt : current, undefined,
            );

            return {
                id: task.id, runId: task.runId, leadId: snapshot.run.leadAgentId,
                workerId: task.workerAgentId, status: task.status, attemptId: latest?.id || '',
            };
        })).slice(0, OFFICE_TASK_LIMIT);

        this.sequence = watermark;
        window.dispatchEvent(new CustomEvent(OFFICE_EVENT, {
            detail: { sequence: watermark, tasks, events: delivered },
        }));
    }

    get hasLiveEvents(): boolean { return this.connected; }
}
