import type { Locale } from './i18n.js';
import type { OfficeAgent } from './runtime-roster.js';
import { OfficeTeamProjection, type OfficeTeamState } from './team-office-state.js';

export interface OfficeHeaderProjection {
    running: OfficeAgent[];
    present: number;
}

// The header is a presentation projection, not another source of presence.
// Durable tasks can make an agent present without inventing an open chat.
export function projectOfficeHeader(agents: readonly OfficeAgent[], team?: OfficeTeamState | null): OfficeHeaderProjection {
    const durable = new OfficeTeamProjection();
    if (team) durable.accept(team, false);

    const running: OfficeAgent[] = [];
    let present = 0;

    for (const agent of agents) {
        const task = durable.agent(agent.id);
        const working = agent.status === 'running' || task.running;
        if (working) running.push(agent);
        if (working || agent.openChats > 0 || task.present) present++;
    }

    return { running, present };
}

export function officeStatusLabel(header: OfficeHeaderProjection, language: Locale, empty = false): string {
    const vietnamese = language === 'vi';
    if (header.running.length) return header.running.length + (vietnamese ? ' đang làm việc' : ' working');
    if (!header.present && empty) return vietnamese ? 'Chưa có agent' : 'No agents present';

    return header.present + (vietnamese ? ' đang có mặt' : ' present');
}

export function sameOfficeRoster(left: readonly OfficeAgent[], right: readonly OfficeAgent[]): boolean {
    return left.length === right.length && left.every((agent, index) => {
        const next = right[index];
        return agent.id === next.id && agent.name === next.name && agent.avatar === next.avatar &&
            agent.openChats === next.openChats && agent.status === next.status &&
            agent.screenKey === next.screenKey && agent.activityLabel === next.activityLabel;
    });
}
