import { translate } from './i18n.js';

export type Mascot = 'black' | 'orange' | 'cat4' | 'calico' | 'cat5' | 'cat6';

export interface AgentInput {
    name: string;
    avatar: Mascot;
    purpose: string;
    persona: string;
    provider: string;
    permissionMode: 'read-only';
    role?: string;
    skillIds?: string[];
}

export interface StoredAgent extends AgentInput {
    id: string;
    legacy: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface ProjectInput {
    name: string;
    description: string;
    rootDir: string;
}

export interface StoredProject extends ProjectInput {
    id: string;
    createdAt: string;
    updatedAt: string;
}

export interface WorkspaceInput {
    name: string;
    projectId: string;
    path: string;
}

export interface StoredWorkspace extends WorkspaceInput {
    id: string;
    legacy: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface AgentRoleCatalog {
    roles: { id: string; label: string; defaultSkillIds: string[] }[];
    skills: { id: string; label: string; description: string }[];
}

export interface RosterBinding {
    ListAgentRoleCatalog?(): Promise<AgentRoleCatalog>;
    ListProjectAgents?(projectId: string): Promise<StoredAgent[]>;
    SetProjectAgents?(projectId: string, agentIds: string[]): Promise<StoredAgent[]>;
    ListAgents(): Promise<StoredAgent[]>;
    CreateAgent(input: AgentInput): Promise<StoredAgent>;
    UpdateAgent(id: string, input: AgentInput): Promise<StoredAgent>;
    DeleteAgent(id: string): Promise<void>;
    ListProjects(): Promise<StoredProject[]>;
    CreateProject(input: ProjectInput): Promise<StoredProject>;
    UpdateProject(id: string, input: ProjectInput): Promise<StoredProject>;
    DeleteProject(id: string): Promise<void>;
    ListWorkspaces(projectId: string): Promise<StoredWorkspace[]>;
    CreateWorkspace(input: WorkspaceInput): Promise<StoredWorkspace>;
    UpdateWorkspace(id: string, input: WorkspaceInput): Promise<StoredWorkspace>;
    DeleteWorkspace(id: string): Promise<void>;
    PickWorkspace(): Promise<string>;
}

export const MASCOTS: readonly Mascot[] = ['black', 'orange', 'cat4', 'calico', 'cat5', 'cat6'];

export function permissionDescription(providerId: string): string {
    switch (providerId) {
        case 'claude':
            return translate('roster_client_can_read_and_search_files_file_edits');
        case 'codex':
            return translate('roster_client_can_inspect_files_and_run_read_only');
        default:
            return translate('roster_client_select_a_provider_to_use_this_agent');
    }
}

export function permissionLimit(): string {
    return translate('roster_client_direct_writes_are_blocked_where_supported_reviewed');
}

// Native picker and backend revalidate the resolved folder. This lexical check
// keeps hidden and credential paths out of the project controls.
export function safeProjectFolder(path: string): boolean {
    if (!/^(?:[a-z]:[\\/]|[\\/])/i.test(path)) return false;

    const protectedFolders = ['credentials', 'secrets', 'keyrings', 'appdata'];
    return !path.split(/[\\/]/).some(part => part.startsWith('.') || protectedFolders.includes(part.toLowerCase()));
}

export function projectFolderHint(): string {
    return translate('roster_client_choose_a_normal_project_folder_not_hidden');
}
