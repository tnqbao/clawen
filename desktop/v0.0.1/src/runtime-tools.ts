import type { RunEvent, ToolActivity, ToolActivityRecord, ToolCategory, ToolStatus } from './runtime-client.js';

const categories = new Set<ToolCategory>(['command', 'file', 'search', 'web', 'mcp', 'tool']);
const statuses = new Set<ToolStatus>(['running', 'completed', 'failed', 'cancelled']);

/** Runtime-confirmed, in-memory activity only. Tool content and arguments are never retained. */
export class ToolActivityIndex {
    private readonly sessions = new Map<string, Map<string, Map<string, ToolActivity>>>();
    private readonly finished = new Set<string>();

    accept(event: RunEvent): boolean {
        if (event.kind !== 'tool') return false;
        return this.merge(event, false);
    }

    hydrate(records: ToolActivityRecord[]): void {
        for (const record of records) this.merge(record, true);
    }

    private merge(event: Pick<RunEvent, 'sessionId' | 'turnId' | 'toolId' | 'toolCategory' | 'toolStatus'>, snapshot: boolean): boolean {
        const { sessionId, turnId, toolId, toolCategory, toolStatus } = event;
        if (!toolId || !toolCategory || !toolStatus
            || !categories.has(toolCategory) || !statuses.has(toolStatus)) return false;

        const key = sessionId + ':' + turnId;
        if (this.finished.has(key) && !snapshot) return false;
        const finalStatus = this.finished.has(key) && toolStatus === 'running' ? 'cancelled' : toolStatus;

        const turns = this.sessions.get(sessionId) ?? new Map<string, Map<string, ToolActivity>>();
        const tools = turns.get(turnId) ?? new Map<string, ToolActivity>();
        const previous = tools.get(toolId);
        if (previous && previous.status !== 'running') return false;
        if (previous?.category === toolCategory && previous.status === finalStatus) return false;

        tools.set(toolId, { id: toolId, category: toolCategory, status: finalStatus });
        turns.set(turnId, tools);
        this.sessions.set(sessionId, turns);
        return true;
    }

    finish(sessionId: string, turnId: string): void {
        this.finished.add(sessionId + ':' + turnId);

        const tools = this.sessions.get(sessionId)?.get(turnId);
        if (!tools) return;

        // A turn ending is not proof that every unfinished tool succeeded.
        for (const tool of tools.values()) {
            if (tool.status === 'running') tool.status = 'cancelled';
        }
    }

    byTurn(sessionId: string): ReadonlyMap<string, ToolActivity[]> {
        const turns = this.sessions.get(sessionId);
        return new Map([...turns ?? []].map(([turn, tools]) => [turn, [...tools.values()]]));
    }
}
