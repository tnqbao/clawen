import { t, locale } from './i18n.js';
import type { Host } from './host-settings.js';
import type { ModelCapabilities, ModelOptions } from './runtime-model-picker.js';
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
    source: 'path' | 'custom' | 'desktop-app';
    authStatus?: ProviderAuthStatus;
}

export type RunStatus = 'idle' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export interface SessionInput extends ModelOptions {
    agentId: AgentID;
    provider: string;
    workingDir: string;
    workspaceId?: string;
    projectId?: string;
    title: string;
}

export interface ForkSessionInput {
    sessionId: string;
    throughMessageId?: string;
}

export interface ChatSession extends SessionInput {
    hostId?: string;
    remoteResumeBlocked?: boolean;
    forkSourceSessionId?: string;
    forkSourceMessageId?: string;
    forkMode?: 'branch' | 'duplicate';
    forkContextMode?: 'visible-transcript';
    forkContextTruncated?: boolean;
    id: string;
    providerSessionId: string;
    personal?: boolean;
    teamManaged?: boolean;
    teamSource?: boolean;
    status: RunStatus;
    createdAt: string;
    updatedAt: string;
}

export interface TokenUsage {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadInputTokens?: number;
    cacheWriteInputTokens?: number;
    inputIncludesCache: boolean;
}

export interface ChatMessage extends ModelOptions {
    tokenUsage?: TokenUsage;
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
    | 'git-log' | 'test' | 'build' | 'terminal' | 'wait' | 'edit-file' | 'search-web' | 'browser'
    | 'app' | 'mcp' | 'generic';

export interface ToolDetails {
    tool: string;
    command?: string;
    commandOmitted?: boolean;
    waitSeconds?: number;
    exitCode?: number;
    outputBytes?: number;
    outputLines?: number;
    outputPreview?: string[];
    outputOmitted?: boolean;
    resultCount?: number;
    failure?: 'exit' | 'provider' | 'cancelled' | 'missing-result';
}

export interface ToolActivity {
    id: string;
    category: ToolCategory;
    status: ToolStatus;
    action?: ToolAction;
    details?: ToolDetails;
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
    toolDetails?: ToolDetails;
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
    toolDetails?: ToolDetails;
    startedAt?: number;
    updatedAt?: number;
    delta?: string;
    status?: RunStatus;
    error?: string;
}

export interface RuntimeBinding extends RosterBinding {
    ListProviders(): Promise<Provider[]>;
    ListProviderModelCapabilities?(provider: string): Promise<ModelCapabilities>;
    SetSessionModelOptions?(sessionID: string, model: string, effort: string): Promise<ChatSession>;
    ListProviderSettings?(): Promise<ProviderSetting[]>;
    ConfigureProvider?(input: ProviderConfiguration): Promise<ProviderSetting>;
    PickProviderExecutable?(id: string): Promise<string>;
    CheckProviderAuthentication?(id: string): Promise<ProviderSetting>;
    ListSessions(agentID: string): Promise<ChatSession[]>;
    ListMessages(sessionID: string): Promise<ChatMessage[]>;
    ListToolActivity?(sessionID: string): Promise<ToolActivityRecord[]>;
    CreateSession(input: SessionInput): Promise<ChatSession>;
    ListWorkspaceHosts?(): Promise<Host[]>;
    DiscoverRemoteProviders?(hostID: string): Promise<Provider[]>;
    CreateRemoteSession?(input: SessionInput, hostID: string): Promise<ChatSession>;
    ForkSession?(input: ForkSessionInput): Promise<ChatSession>;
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
    'agent runtime is closed': 'Runtime agent đã đóng.',
    'unknown agent': 'Không tìm thấy agent.',
    'conversation not found': 'Không tìm thấy hội thoại.',
    'only completed, inactive ordinary conversations can be copied or branched': 'Chỉ có thể nhân bản hoặc tách hội thoại thông thường đã hoàn thành và không còn hoạt động.',
    'select a message in a completed turn; copied history must contain only completed turns': 'Chọn tin nhắn trong lượt đã hoàn thành. Lịch sử sao chép chỉ gồm các lượt đã hoàn thành.',
    'conversation history exceeds the local copy limit; branch from an earlier turn': 'Lịch sử hội thoại vượt giới hạn sao chép trên máy. Hãy tách từ lượt trước đó.',
    'unknown agent provider': 'Không tìm thấy provider của agent.',
    'agent CLI is not installed or is unavailable': 'CLI chưa được cài đặt hoặc không khả dụng.',
    'agent provider is disabled; enable it in Settings': 'Provider đã bị tắt; hãy bật lại trong Cài đặt.',
    'select an existing workspace directory': 'Chọn một thư mục workspace hiện có.',
    'could not access personal chat workspace': 'Không truy cập được workspace hội thoại cá nhân.',
    'enter a non-empty prompt of at most 64 KiB': 'Nhập yêu cầu không rỗng, tối đa 64 KiB.',
    'this conversation already has a running turn': 'Hội thoại này đang xử lý một yêu cầu.',
    'six conversations are already running; stop or wait for one': 'Sáu hội thoại đang chạy; hãy dừng hoặc chờ một hội thoại.',
    'could not access conversation history': 'Không truy cập được lịch sử hội thoại.',
    'conversation title must be at most 256 bytes': 'Tiêu đề hội thoại tối đa 256 byte.',
    'this folder is already registered': 'Thư mục này đã được đăng ký.',
    'agent provider is disabled': 'Provider đã bị tắt.',
    'could not read or save local provider settings': 'Không đọc hoặc lưu được cấu hình provider trên máy.',
    'choose the supported provider executable': 'Chọn executable của provider được hỗ trợ.',
    'agent CLI not installed or not available on PATH': 'CLI chưa được cài đặt hoặc không có trong PATH.',
    'invalid agent request': 'Yêu cầu agent không hợp lệ.',
    'agent output exceeds the configured limit': 'Phản hồi agent vượt giới hạn cấu hình.',
    'invalid or incomplete agent event stream': 'Luồng sự kiện agent không hợp lệ hoặc không đầy đủ.',
    'agent CLI run failed': 'CLI không hoàn thành yêu cầu.',
    'The CLI returned an incomplete or unsupported response. Check its version.': 'CLI trả về phản hồi không đầy đủ hoặc không hỗ trợ. Kiểm tra phiên bản.',
    'Agent response exceeded the local size limit.': 'Phản hồi vượt giới hạn kích thước trên máy.',
    'Agent reached the maximum run duration.': 'Agent đã vượt thời gian chạy tối đa.',
    'Could not save the agent response to local history.': 'Không lưu được phản hồi vào lịch sử trên máy.',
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
        : typeof error === 'string' ? error : t('Unable to complete the request.', 'Không thể thực hiện yêu cầu.');

    return locale() === 'vi' ? errorLabels[message] || message : message;
}
