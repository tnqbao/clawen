import { t } from './i18n.js';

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
            return t('Can read and search files. File edits and shell commands are disabled.',
                'Có thể đọc và tìm kiếm tệp. Không được sửa tệp hoặc chạy lệnh shell.');
        case 'codex':
            return t('Can inspect files and run read-only commands. File edits are blocked.',
                'Có thể kiểm tra tệp và chạy lệnh chỉ đọc. Không được sửa tệp.');
        default:
            return t('Select a provider to use this agent.', 'Chọn provider để sử dụng agent này.');
    }
}

export function permissionLimit(): string {
    return t('Direct writes are blocked. Where supported, reviewed project changes are applied only in Tasks after explicit approval.', 'Ghi trực tiếp bị chặn. Nếu nền tảng hỗ trợ, thay đổi dự án có duyệt chỉ được áp dụng trong Tác vụ sau khi phê duyệt rõ ràng.');
}

// Native picker and backend revalidate the resolved folder. This lexical check
// keeps hidden and credential paths out of the project controls.
export function safeProjectFolder(path: string): boolean {
    if (!/^(?:[a-z]:[\\/]|[\\/])/i.test(path)) return false;

    const protectedFolders = ['credentials', 'secrets', 'keyrings', 'appdata'];
    return !path.split(/[\\/]/).some(part => part.startsWith('.') || protectedFolders.includes(part.toLowerCase()));
}

export function projectFolderHint(): string {
    return t('Choose a normal project folder, not hidden settings or credentials (such as .aws).',
        'Chọn thư mục dự án thường, không chọn thư mục cấu hình ẩn hoặc chứa thông tin xác thực (như .aws).');
}
