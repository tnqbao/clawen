import { translate } from './i18n.js';
import { AGENT_IDS, type AgentID, type AgentIdentity, type AvatarID, type RuntimeBinding, type RunStatus } from './runtime-client.js';

import { DEFAULT_ACTIVITY_LABEL, type WorkScreen } from './tool-display.js';
import type { StoredAgent } from './roster-client.js';

export interface OfficeAgent {
    id: AgentID;
    name: string;
    avatar: AvatarID;
    openChats: number;
    status: RunStatus;
    screenKey?: WorkScreen;
    activityLabel?: string;
}

export interface OfficeWork {
    screenKey: WorkScreen;
    activityLabel: string;
}

export const EMPTY_AGENT: AgentIdentity = {
    id: '', name: translate('runtime_roster_choose_ai_agent'), role: '',
};

export function toIdentity(agent: StoredAgent): AgentIdentity & { teamRole?: string } {
    return {
        id: agent.id,
        name: agent.name,
        avatar: AGENT_IDS.includes(agent.avatar) ? agent.avatar : 'black',
        role: agent.purpose || 'AI agent',
        provider: agent.provider,
        teamRole: (agent as StoredAgent & { role?: string }).role,
    };
}

export async function loadRoster(binding: RuntimeBinding): Promise<AgentIdentity[]> {
    const agents = await binding.ListAgents();
    return (agents || []).map(toIdentity);
}

export function officeRoster(
    agents: AgentIdentity[], openCounts: ReadonlyMap<AgentID, number>, running: ReadonlySet<AgentID>,
    activity: ReadonlyMap<AgentID, OfficeWork> = new Map(),
): OfficeAgent[] {
    return agents.map(agent => ({
        id: agent.id,
        name: agent.name,
        avatar: agent.avatar || 'black',
        openChats: openCounts.get(agent.id) || 0,
        status: running.has(agent.id) ? 'running' : 'idle',
        ...(running.has(agent.id) ? activity.get(agent.id) || {
            screenKey: 'work-main', activityLabel: DEFAULT_ACTIVITY_LABEL,
        } : {}),
    }));
}
