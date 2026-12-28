import type { RunEvent, ToolActivity, ToolActivityRecord, ToolCategory, ToolStatus, RunStatus } from './runtime-client.js';

const categories = new Set<ToolCategory>(['command', 'file', 'search', 'web', 'mcp', 'tool']);
const statuses = new Set<ToolStatus>(['running', 'completed', 'failed', 'cancelled']);

/** Hydrate durable redacted rows and merge live events without regressing terminal tool state. */
export class ToolActivityIndex {
    private readonly sessions = new Map<string, Map<string, Map<string, ToolActivity>>>();
    private readonly finished = new Map<string, ToolStatus>();
    private readonly provisional = new Set<string>();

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

        const key = JSON.stringify([sessionId, turnId]);
        const itemKey = JSON.stringify([sessionId, turnId, toolId]);
        const terminal = this.finished.get(key);
        if (terminal && toolStatus === 'running' && !snapshot) return false;
        const finalStatus = terminal && toolStatus === 'running' ? terminal : toolStatus;

        const turns = this.sessions.get(sessionId) ?? new Map<string, Map<string, ToolActivity>>();
        const tools = turns.get(turnId) ?? new Map<string, ToolActivity>();
        const previous = tools.get(toolId);
        if (previous && previous.status !== 'running' && !this.provisional.has(itemKey)) return false;
        if (previous && this.provisional.has(itemKey) && toolStatus === 'running') return false;
        if (previous?.category === toolCategory && previous.status === finalStatus) return false;

        tools.set(toolId, { id: toolId, category: toolCategory, status: finalStatus });
        if (terminal && toolStatus === 'running') this.provisional.add(itemKey);
        else this.provisional.delete(itemKey);
        turns.set(turnId, tools);
        this.sessions.set(sessionId, turns);
        return true;
    }

    finish(sessionId: string, turnId: string, status: RunStatus): void {
        const terminal = status === 'cancelled' || status === 'interrupted' ? 'cancelled' : 'failed';
        this.finished.set(JSON.stringify([sessionId, turnId]), terminal);

        const tools = this.sessions.get(sessionId)?.get(turnId);
        if (!tools) return;

        // A turn ending is not proof that every unfinished tool succeeded.
        for (const tool of tools.values()) {
            if (tool.status !== 'running') continue;
            tool.status = terminal;
            this.provisional.add(JSON.stringify([sessionId, turnId, tool.id]));
        }
    }

    byTurn(sessionId: string): ReadonlyMap<string, ToolActivity[]> {
        const turns = this.sessions.get(sessionId);
        return new Map([...turns ?? []].map(([turn, tools]) => [turn, [...tools.values()]]));
    }
}
