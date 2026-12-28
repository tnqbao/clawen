import { MASCOTS, type Mascot, type RosterBinding } from './roster-client.js';

export const AGENT_IDS = MASCOTS;
export type AvatarID = Mascot;
export type AgentID = string;

export interface AgentIdentity {
    id: AgentID;
    name: string;
    role: string;
    avatar?: AvatarID;
    provider?: string;
}

export type ProviderAuthStatus = 'not_checked' | 'authenticated' | 'unauthenticated';

export interface Provider {
    id: string;
    name: string;
    installed: boolean;
    enabled?: boolean;
    authStatus?: ProviderAuthStatus;
}

export interface ProviderConfiguration {
    id: string;
    enabled: boolean;
    executablePath: string;
}

export interface ProviderSetting extends ProviderConfiguration {
    name: string;
    installed: boolean;
    source: 'path' | 'custom';
    authStatus?: ProviderAuthStatus;
}

export type RunStatus = 'idle' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export interface SessionInput {
    agentId: AgentID;
    provider: string;
    workingDir: string;
    workspaceId?: string;
    projectId?: string;
    title: string;
}

export interface ChatSession extends SessionInput {
    id: string;
    providerSessionId: string;
    personal?: boolean;
    status: RunStatus;
    createdAt: string;
    updatedAt: string;
}

export interface ChatMessage {
    id: string;
    sessionId: string;
    turnId: string;
    role: 'user' | 'assistant';
    content: string;
    error: string;
    status: RunStatus;
    sequence: number;
    createdAt: string;
    updatedAt: string;
}

export interface Turn {
    id: string;
    sessionId: string;
    user: ChatMessage;
    assistant: ChatMessage;
}

export type ToolCategory = 'command' | 'file' | 'search' | 'web' | 'mcp' | 'tool';
export type ToolStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type ToolAction = 'list-files' | 'read-file' | 'search-code' | 'git-status' | 'git-diff'
    | 'git-log' | 'test' | 'build' | 'terminal' | 'edit-file' | 'search-web' | 'browser'
    | 'app' | 'mcp' | 'generic';

export interface ToolActivity {
    id: string;
    category: ToolCategory;
    status: ToolStatus;
    action?: ToolAction;
    startedAt?: number;
    updatedAt?: number;
}

export interface ToolActivityRecord {
    sessionId: string;
    turnId: string;
    toolId: string;
    toolCategory: ToolCategory;
    toolStatus: ToolStatus;
    toolAction?: ToolAction;
    startedAt?: number;
    updatedAt?: number;
}

export interface RunEvent {
    agentId: AgentID;
    sessionId: string;
    turnId: string;
    kind: 'delta' | 'status' | 'error' | 'tool';
    toolId?: string;
    toolCategory?: ToolCategory;
    toolStatus?: ToolStatus;
    toolAction?: ToolAction;
    startedAt?: number;
    updatedAt?: number;
    delta?: string;
    status?: RunStatus;
    error?: string;
}

export interface RuntimeBinding extends RosterBinding {
    ListProviders(): Promise<Provider[]>;
    ListProviderSettings?(): Promise<ProviderSetting[]>;
    ConfigureProvider?(input: ProviderConfiguration): Promise<ProviderSetting>;
    PickProviderExecutable?(id: string): Promise<string>;
    CheckProviderAuthentication?(id: string): Promise<ProviderSetting>;
    ListSessions(agentID: string): Promise<ChatSession[]>;
    ListMessages(sessionID: string): Promise<ChatMessage[]>;
    ListToolActivity?(sessionID: string): Promise<ToolActivityRecord[]>;
    CreateSession(input: SessionInput): Promise<ChatSession>;
    Send(sessionID: string, prompt: string): Promise<Turn>;
    Cancel(sessionID: string): Promise<void>;
}

interface NativeWindow extends Window {
    go?: {
        main?: {
            Runtime?: RuntimeBinding;
        };
    };
    runtime?: {
        EventsOn(name: string, callback: (event: RunEvent) => void): () => void;
    };
}

const native = window as NativeWindow;

export function runtimeBinding(): RuntimeBinding | undefined {
    return native.go?.main?.Runtime;
}

export function subscribeToRuns(callback: (event: RunEvent) => void): (() => void) | undefined {
    return native.runtime?.EventsOn('clawen:run-event', callback);
}

export function providerAvailable(provider: Provider | undefined): boolean {
    return !!provider?.installed && provider.enabled !== false;
}

export function isTerminal(status: RunStatus | undefined): boolean {
    return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'interrupted';
}

const errorLabels: Record<string, string> = {
    'Agent CLI failed. Check its installation, authentication and configuration.': 'CLI không hoàn thành lượt chat. Kiểm tra provider hoặc thử lại.',
    'Could not start the agent CLI. Check the configured executable and working directory.': 'Không khởi động được CLI. Kiểm tra executable và thư mục.',
    'The agent CLI reports an authentication error. Check sign-in in Provider settings.': 'CLI báo lỗi xác thực. Kiểm tra đăng nhập trong Cài đặt provider.',
    "The installed CLI rejected Clawen's command or configuration. Check the supported CLI version.": 'CLI từ chối tham số hoặc cấu hình. Kiểm tra phiên bản CLI.',
    'The CLI rejected the workspace or sandbox permissions. Check the selected directory and CLI trust configuration.': 'CLI từ chối thư mục hoặc quyền sandbox. Kiểm tra thư mục và quyền.',
    'The agent provider reports a usage or rate limit. Check quota before retrying.': 'Provider báo vượt giới hạn sử dụng. Kiểm tra quota rồi thử lại.',
    'The CLI could not connect to its provider. Check the network and provider availability.': 'CLI không kết nối được provider. Kiểm tra mạng và provider.',
};

export function errorText(error: unknown): string {
    const message = error instanceof Error ? error.message
        : typeof error === 'string' ? error : 'Không thể thực hiện yêu cầu.';

    return errorLabels[message] || message;
}
