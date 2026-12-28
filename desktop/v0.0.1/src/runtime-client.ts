import type { StoredAgent } from './runtime-roster.js';

export const AGENT_IDS = ['black', 'orange', 'cat4', 'calico', 'cat5', 'cat6'] as const;
export type AvatarID = typeof AGENT_IDS[number];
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

export interface ToolActivity {
    id: string;
    category: ToolCategory;
    status: ToolStatus;
}

export interface ToolActivityRecord {
    sessionId: string;
    turnId: string;
    toolId: string;
    toolCategory: ToolCategory;
    toolStatus: ToolStatus;
}

export interface RunEvent {
    agentId: AgentID;
    sessionId: string;
    turnId: string;
    kind: 'delta' | 'status' | 'error' | 'tool';
    toolId?: string;
    toolCategory?: ToolCategory;
    toolStatus?: ToolStatus;
    delta?: string;
    status?: RunStatus;
    error?: string;
}

export interface RuntimeBinding {
    ListAgents(): Promise<StoredAgent[]>;
    ListProviders(): Promise<Provider[]>;
    ListProviderSettings?(): Promise<ProviderSetting[]>;
    ConfigureProvider?(input: ProviderConfiguration): Promise<ProviderSetting>;
    PickProviderExecutable?(id: string): Promise<string>;
    CheckProviderAuthentication?(id: string): Promise<ProviderSetting>;
    ListSessions(agentID: string): Promise<ChatSession[]>;
    ListMessages(sessionID: string): Promise<ChatMessage[]>;
    ListToolActivity?(sessionID: string): Promise<ToolActivityRecord[]>;
    CreateSession(input: SessionInput): Promise<ChatSession>;
    PickWorkspace(): Promise<string>;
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

export function errorText(error: unknown): string {
    if (error instanceof Error) return error.message;

    return typeof error === 'string' ? error : 'Không thể thực hiện yêu cầu.';
}
