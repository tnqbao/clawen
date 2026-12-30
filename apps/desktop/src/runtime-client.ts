import type { ContextRef, MemoryBinding } from './project-memory.js';
import type { HistorySearchInput, HistorySearchResult } from './project-history-search.js';
import { translate } from './i18n.js';
import type { TranslationKey } from './translations.js';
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

export function isPersonalConversation(session: ChatSession, workspaceProjectID?: string): boolean {
    return !session.teamManaged && !session.teamSource && !session.projectId && !workspaceProjectID;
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
    commandSteps?: string[];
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

export interface RuntimeBinding extends RosterBinding, Partial<MemoryBinding> {
    ListProviders(): Promise<Provider[]>;
    ListProviderModelCapabilities?(provider: string): Promise<ModelCapabilities>;
    SetSessionModelOptions?(sessionID: string, model: string, effort: string): Promise<ChatSession>;
    ListProviderSettings?(): Promise<ProviderSetting[]>;
    ConfigureProvider?(input: ProviderConfiguration): Promise<ProviderSetting>;
    PickProviderExecutable?(id: string): Promise<string>;
    CheckProviderAuthentication?(id: string): Promise<ProviderSetting>;
    ListSessions(agentID: string): Promise<ChatSession[]>;
    ListMessages(sessionID: string): Promise<ChatMessage[]>;
    SearchProjectHistory?(input: HistorySearchInput): Promise<HistorySearchResult>;
    ListToolActivity?(sessionID: string): Promise<ToolActivityRecord[]>;
    CreateSession(input: SessionInput): Promise<ChatSession>;
    ListWorkspaceHosts?(): Promise<Host[]>;
    DiscoverRemoteProviders?(hostID: string): Promise<Provider[]>;
    CreateRemoteSession?(input: SessionInput, hostID: string): Promise<ChatSession>;
    ForkSession?(input: ForkSessionInput): Promise<ChatSession>;
    Send(sessionID: string, prompt: string): Promise<Turn>;
    SendWithContext?(sessionID: string, prompt: string, refs: ContextRef[]): Promise<Turn>;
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

const errorLabels: Readonly<Record<string, TranslationKey>> = {
    "selected context changed or is unavailable; remove or reselect it before sending": 'project_context_stale',
    "project memory changed or is unavailable; reload and try again": 'project_memory_error',
    "The team report could not start. Worker outcomes remain available.": 'runtime_client_error_auto_report_start',
    "The report is saved in the linked conversation but could not be added to the source chat.": 'runtime_client_error_auto_report_projection',
    "The source conversation changed or could not save the coordinator reply.": 'runtime_client_error_coordinator_reply',
    "select and test a saved remote workspace host": 'runtime_client_error_remote_unavailable',
    "remote execution host is invalid or unavailable": 'runtime_client_error_remote_host',
    "remote provider discovery failed": 'runtime_client_error_remote_discovery',
    "remote session belongs to another host or workspace": 'runtime_client_error_remote_resume_scope',
    "remote stop could not be confirmed; start a new conversation": 'runtime_client_error_remote_stop_unconfirmed',
    "Invalid team plan: return only the requested versioned JSON with valid agents, tasks and dependencies.": 'runtime_client_error_team_plan',
    "Team runtime is closed.": 'runtime_client_error_team_closed',
    "Select a project chat and eligible teammates with configured providers.": 'runtime_client_error_team_input',
    "Team plan request not found. Create a new plan to continue.": 'runtime_client_error_team_request',
    "Team run is not ready for this action.": 'runtime_client_error_team_state',
    "Too many active team runs or pending plans.": 'runtime_client_error_team_capacity',
    "agent runtime is closed": 'runtime_client_error_agent_runtime_is_closed',
    "unknown agent": 'runtime_client_error_unknown_agent',
    "conversation not found": 'runtime_client_error_conversation_not_found',
    "only completed, inactive ordinary conversations can be copied or branched": 'runtime_client_error_only_completed_inactive_ordinary_conversations_can_be_copied_or_branched',
    "select a message in a completed turn; copied history must contain only completed turns": 'runtime_client_error_select_a_message_in_a_completed_turn_copied_history_must_contain_only_completed_turns',
    "conversation history exceeds the local copy limit; branch from an earlier turn": 'runtime_client_error_conversation_history_exceeds_the_local_copy_limit_branch_from_an_earlier_turn',
    "unknown agent provider": 'runtime_client_error_unknown_agent_provider',
    "agent CLI is not installed or is unavailable": 'runtime_client_error_agent_cli_is_not_installed_or_is_unavailable',
    "agent provider is disabled; enable it in Settings": 'runtime_client_error_agent_provider_is_disabled_enable_it_in_settings',
    "select an existing workspace directory": 'runtime_client_error_select_an_existing_workspace_directory',
    "could not access personal chat workspace": 'runtime_client_error_could_not_access_personal_chat_workspace',
    "enter a non-empty prompt of at most 64 KiB": 'runtime_client_error_enter_a_nonempty_prompt_of_at_most_64_kib',
    "this conversation already has a running turn": 'runtime_client_error_this_conversation_already_has_a_running_turn',
    "six conversations are already running; stop or wait for one": 'runtime_client_error_six_conversations_are_already_running_stop_or_wait_for_one',
    "could not access conversation history": 'runtime_client_error_could_not_access_conversation_history',
    "conversation title must be at most 256 bytes": 'runtime_client_error_conversation_title_must_be_at_most_256_bytes',
    "this folder is already registered": 'runtime_client_error_this_folder_is_already_registered',
    "agent provider is disabled": 'runtime_client_error_agent_provider_is_disabled',
    "could not read or save local provider settings": 'runtime_client_error_could_not_read_or_save_local_provider_settings',
    "choose the supported provider executable": 'runtime_client_error_choose_the_supported_provider_executable',
    "agent CLI not installed or not available on PATH": 'runtime_client_error_agent_cli_not_installed_or_not_available_on_path',
    "invalid agent request": 'runtime_client_error_invalid_agent_request',
    "agent output exceeds the configured limit": 'runtime_client_error_agent_output_exceeds_the_configured_limit',
    "invalid or incomplete agent event stream": 'runtime_client_error_invalid_or_incomplete_agent_event_stream',
    "agent CLI run failed": 'runtime_client_error_agent_cli_run_failed',
    "The CLI returned an incomplete or unsupported response. Check its version.": 'runtime_client_error_the_cli_returned_an_incomplete_or_unsupported_response_check_its_version',
    "Agent response exceeded the local size limit.": 'runtime_client_error_agent_response_exceeded_the_local_size_limit',
    "Agent reached the maximum run duration.": 'runtime_client_error_agent_reached_the_maximum_run_duration',
    "Could not save the agent response to local history.": 'runtime_client_error_could_not_save_the_agent_response_to_local_history',
    "Agent CLI failed. Check its installation, authentication and configuration.": 'runtime_client_error_agent_cli_failed_check_its_installation_authentication_and_configuration',
    "Could not start the agent CLI. Check the configured executable and working directory.": 'runtime_client_error_could_not_start_the_agent_cli_check_the_configured_executable_and_working_directory',
    "The agent CLI reports an authentication error. Check sign-in in Provider settings.": 'runtime_client_error_the_agent_cli_reports_an_authentication_error_check_signin_in_provider_settings',
    "The installed CLI rejected Clawen's command or configuration. Check the supported CLI version.": 'runtime_client_error_the_installed_cli_rejected_clawens_command_or_configuration_check_the_supported_cli_version',
    "The CLI rejected the workspace or sandbox permissions. Check the selected directory and CLI trust configuration.": 'runtime_client_error_the_cli_rejected_the_workspace_or_sandbox_permissions_check_the_selected_directory_and_cli_trust_configuration',
    "The agent provider reports a usage or rate limit. Check quota before retrying.": 'runtime_client_error_the_agent_provider_reports_a_usage_or_rate_limit_check_quota_before_retrying',
    "The CLI could not connect to its provider. Check the network and provider availability.": 'runtime_client_error_the_cli_could_not_connect_to_its_provider_check_the_network_and_provider_availability',
};

export function errorText(error: unknown): string {
    const message = error instanceof Error ? error.message
        : typeof error === 'string' ? error : translate('runtime_client_unable_to_complete_the_request');

    const key = Object.hasOwn(errorLabels, message) ? errorLabels[message] : undefined;
    return key ? translate(key) : message;
}
