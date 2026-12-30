import { translateFor, type Locale } from './i18n.js';
import type { OfficeAgent } from './runtime-roster.js';
import { OfficeTeamProjection, type OfficeCoordinationProgress, type OfficeTeamState } from './team-office-state.js';

export interface OfficeHeaderProjection {
    running: OfficeAgent[];
    coordinating: {agent: OfficeAgent; progress: OfficeCoordinationProgress}[];
    present: number;
}

// The header is a presentation projection, not another source of presence.
// Durable tasks can make an agent present without inventing an open chat.
export function projectOfficeHeader(agents: readonly OfficeAgent[], team?: OfficeTeamState | null): OfficeHeaderProjection {
    const durable = new OfficeTeamProjection();
    if (team) durable.accept(team, false);

    const running: OfficeAgent[] = [];
    const coordinating: OfficeHeaderProjection['coordinating'] = [];
    let present = 0;

    for (const agent of agents) {
        const task = durable.agent(agent.id);
        const working = agent.status === 'running' || task.running;
        if (working) running.push(agent);
        else if (task.coordination) coordinating.push({agent, progress: task.coordination});
        if (working || agent.openChats > 0 || task.present) present++;
    }

    return { running, coordinating, present };
}

export function officeStatusLabel(header: OfficeHeaderProjection, language: Locale, empty = false): string {
    const active: string[] = [];
    if (header.running.length) active.push(translateFor(language, 'native_office_working_count', { count: header.running.length }));
    if (header.coordinating.length) active.push(translateFor(language, 'native_office_coordinating_count', { count: header.coordinating.length }));
    if (active.length) return active.join(' · ');
    if (!header.present && empty) return translateFor(language, 'native_office_no_agents_present');

    return translateFor(language, 'native_office_present_count', { count: header.present });
}

export function sameOfficeRoster(left: readonly OfficeAgent[], right: readonly OfficeAgent[]): boolean {
    return left.length === right.length && left.every((agent, index) => {
        const next = right[index];
        return agent.id === next.id && agent.name === next.name && agent.avatar === next.avatar &&
            agent.openChats === next.openChats && agent.status === next.status &&
            agent.screenKey === next.screenKey && agent.activityLabel === next.activityLabel;
    });
}
