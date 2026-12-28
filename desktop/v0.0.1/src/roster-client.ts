export type Mascot = 'black' | 'orange' | 'cat4' | 'calico' | 'cat5' | 'cat6';

export interface AgentInput {
    name: string;
    avatar: Mascot;
    purpose: string;
    persona: string;
    provider: string;
    permissionMode: 'read-only';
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

export interface RosterBinding {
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
