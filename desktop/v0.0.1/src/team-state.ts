import { liveRun, subscribeToTeam, type TeamBinding, type TeamEvent, type TeamRun, type TeamSnapshot } from './team-client.js';

const OFFICE_EVENT = 'clawen:team-office-state';

export class TeamState {
    runs: TeamRun[] = [];
    snapshots = new Map<string, TeamSnapshot>();

    private sequence = 0;
    private queue: TeamEvent[] = [];
    private draining = false;
    private connected = false;
    private listRevision = 0;

    constructor(
        private readonly binding: TeamBinding,
        private readonly change: () => void,
        private readonly failure: (error: unknown) => void,
    ) {}

    async start(): Promise<void> {
        this.connected = !!subscribeToTeam(event => this.receive(event));
        await this.refreshList();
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
        await Promise.all(live.map(run => this.load(run.id)));
        this.publish([]);
        this.change();
    }

    async load(runId: string): Promise<TeamSnapshot> {
        const snapshot = await this.binding.GetTeamRun(runId);
        return this.accept(snapshot);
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
        if (!event || !Number.isSafeInteger(event.sequence) || !event.runId || event.sequence <= this.sequence) return;

        // Wails events cross a separate Office boundary; never forward raw objects.
        this.queue.push({ sequence: event.sequence, runId: event.runId, taskId: event.taskId || '',
            attemptId: event.attemptId || '', kind: event.kind, status: event.status });
        if (!this.draining) void this.drain();
    }

    private async drain(): Promise<void> {
        this.draining = true;

        try {
            while (this.queue.length) {
                const events = this.queue.splice(0).sort((a, b) => a.sequence - b.sequence);
                const ids = [...new Set(events.map(event => event.runId))];
                await Promise.all(ids.map(id => this.load(id)));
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
        const delivered = events.filter(event =>
            event.sequence > this.sequence
            && (this.snapshots.get(event.runId)?.lastSequence || 0) >= event.sequence,
        );

        // When reconnecting, the latest durable sequence is a snapshot watermark.
        // An older event must not animate a handoff after a new snapshot loaded.
        const watermark = Math.max(this.sequence, ...snapshots.map(snapshot => snapshot.lastSequence));
        const tasks = snapshots.flatMap(snapshot => (snapshot.tasks || []).map(task => {
            const attempts = (snapshot.attempts || []).filter(attempt => attempt.taskId === task.id);
            const latest = attempts.reduce<typeof attempts[number] | undefined>(
                (current, attempt) => !current || attempt.number > current.number ? attempt : current, undefined,
            );

            return {
                id: task.id, runId: task.runId, leadId: snapshot.run.leadAgentId,
                workerId: task.workerAgentId, status: task.status, attemptId: latest?.id || '',
            };
        }));

        this.sequence = watermark;
        window.dispatchEvent(new CustomEvent(OFFICE_EVENT, {
            detail: { sequence: watermark, tasks, events: delivered },
        }));
    }

    get hasLiveEvents(): boolean { return this.connected; }
}
