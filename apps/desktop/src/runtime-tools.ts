import { normalizeToolAction, normalizeToolDetails, mergeToolDetails, chatToolKey } from './tool-display.js';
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

    private merge(event: Pick<RunEvent, 'sessionId' | 'turnId' | 'toolId' | 'toolCategory' | 'toolStatus' | 'toolAction' | 'toolDetails' | 'startedAt' | 'updatedAt'>, snapshot: boolean): boolean {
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
        const incomingAction = normalizeToolAction(event.toolAction);
        const action = incomingAction && incomingAction !== 'generic' ? incomingAction : previous?.action || incomingAction;
        const details = mergeToolDetails(previous?.details, normalizeToolDetails(event.toolDetails));
        const detailChanged = JSON.stringify(previous?.details) !== JSON.stringify(details);
        const startedAt = previous?.startedAt || validTimestamp(event.startedAt);
        const incomingUpdatedAt = validTimestamp(event.updatedAt);
        const updatedAt = previous?.updatedAt === undefined ? incomingUpdatedAt
            : incomingUpdatedAt === undefined ? previous.updatedAt : Math.max(previous.updatedAt, incomingUpdatedAt);
        if (previous && previous.status !== 'running' && !this.provisional.has(itemKey)) {
            // A later authoritative snapshot may enrich a legacy terminal row's
            // fixed action metadata, but never change its terminal status.
            if (snapshot && previous.status === finalStatus && previous.category === toolCategory
                && (previous.action !== action || previous.startedAt !== startedAt || previous.updatedAt !== updatedAt || detailChanged)) {
                Object.assign(previous, { action, startedAt, updatedAt, details });
                return true;
            }

            return false;
        }
        if (previous && this.provisional.has(itemKey) && toolStatus === 'running') return false;
        if (previous?.category === toolCategory && previous.status === finalStatus
            && previous.action === action && previous.startedAt === startedAt && previous.updatedAt === updatedAt && !detailChanged) return false;

        tools.set(toolId, { id: toolId, category: toolCategory, status: finalStatus, action, startedAt, updatedAt, details });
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

    active(sessionId: string): ToolActivity | undefined {
        const turns = this.sessions.get(sessionId);
        let newest: ToolActivity | undefined;
        let newestAt = -Infinity;

        for (const tools of turns?.values() || []) {
            for (const tool of tools.values()) {
                if (tool.status !== 'running') continue;

                const at = tool.startedAt ?? tool.updatedAt ?? NaN;
                if (!newest || !Number.isFinite(at) || at >= newestAt) {
                    newest = tool;
                    newestAt = Number.isFinite(at) ? at : newestAt;
                }
            }
        }

        return newest;
    }

    forTurn(sessionId: string, turnId: string): ToolActivity[] {
        return [...this.sessions.get(sessionId)?.get(turnId)?.values() || []];
    }

    byTurn(sessionId: string): ReadonlyMap<string, ToolActivity[]> {
        const turns = this.sessions.get(sessionId);
        return new Map([...turns ?? []].map(([turn, tools]) => [turn, [...tools.values()]]));
    }
}

function validTimestamp(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export interface ToolActivityGroup {
    tools: ToolActivity[];
    totalDurationMs?: number;
}

function sameCompletedAction(left: ToolActivity, right: ToolActivity): boolean {
    return left.status === 'completed' && right.status === 'completed'
        && left.category === right.category
        && chatToolKey(left.action, left.category, left.details) === chatToolKey(right.action, right.category, right.details);
}

function measuredDuration(tool: ToolActivity): number | undefined {
    const start = validTimestamp(tool.startedAt);
    const end = validTimestamp(tool.updatedAt);
    if (start === undefined || end === undefined || end < start) return undefined;
    return end - start;
}

/** Group only adjacent successful actions; do not hide errors or active tools. */
export function groupToolActivity(tools: readonly ToolActivity[]): ToolActivityGroup[] {
    const groups: ToolActivityGroup[] = [];

    for (const tool of tools) {
        const previous = groups.at(-1);
        const duration = measuredDuration(tool);
        if (previous && sameCompletedAction(previous.tools[0], tool)) {
            previous.tools.push(tool);
            const total = (previous.totalDurationMs ?? NaN) + (duration ?? NaN);
            previous.totalDurationMs = Number.isSafeInteger(total) ? total : undefined;
        } else {
            groups.push({ tools: [tool], totalDurationMs: duration });
        }
    }

    return groups;
}

/** Completed name-only exec events are retained, but kept out of the primary
 * action timeline. No inference about correlation with shell commands. */
export function partitionToolActivity(tools: readonly ToolActivity[]): { visible: ToolActivity[]; supplemental: ToolActivity[] } {
    const visible: ToolActivity[] = [];
    const supplemental: ToolActivity[] = [];
    for (const tool of tools) {
        const detail = tool.details;
        const nameOnly = tool.status === 'completed' && tool.category === 'tool' && detail?.tool === 'exec'
            && (!tool.action || tool.action === 'generic') && !detail.command && !detail.commandSteps?.length
            && detail.exitCode === undefined && detail.outputBytes === undefined && detail.resultCount === undefined
            && detail.waitSeconds === undefined && !detail.outputPreview?.length && !detail.failure;
        (nameOnly ? supplemental : visible).push(tool);
    }
    return { visible, supplemental };
}
