import { AGENT_IDS, type AgentID, type AgentIdentity, type AvatarID, type RuntimeBinding, type RunStatus } from './runtime-client.js';

export interface StoredAgent {
    id: string;
    name: string;
    avatar: AvatarID;
    purpose: string;
    persona: string;
    provider: string;
    permissionMode: 'read-only';
    legacy: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface OfficeAgent {
    id: AgentID;
    name: string;
    avatar: AvatarID;
    openChats: number;
    status: RunStatus;
}

export const EMPTY_AGENT: AgentIdentity = {
    id: '', name: 'Chọn AI agent', role: '',
};

export function toIdentity(agent: StoredAgent): AgentIdentity {
    return {
        id: agent.id,
        name: agent.name,
        avatar: AGENT_IDS.includes(agent.avatar) ? agent.avatar : 'black',
        role: agent.purpose || 'AI agent',
        provider: agent.provider,
    };
}

export async function loadRoster(binding: RuntimeBinding): Promise<AgentIdentity[]> {
    const agents = await binding.ListAgents();
    return (agents || []).map(toIdentity);
}

export function officeRoster(
    agents: AgentIdentity[], openCounts: ReadonlyMap<AgentID, number>, running: ReadonlySet<AgentID>,
): OfficeAgent[] {
    return agents.map(agent => ({
        id: agent.id,
        name: agent.name,
        avatar: agent.avatar || 'black',
        openChats: openCounts.get(agent.id) || 0,
        status: running.has(agent.id) ? 'running' : 'idle',
    }));
}
