import {
    AGENT_IDS, errorText, isTerminal, subscribeToRuns,
    type AgentID, type AgentIdentity, type ChatMessage, type ChatSession,
    type Provider, type RunEvent, type RunStatus, type RuntimeBinding,
} from './runtime-client.js';
import {
    configureRuntimeChrome, element, renderMessages, renderRoster, renderSessionHeader, renderSetup,
    statusLabel, updateVisibleMessage, updateRunningDuration, type NewSessionSetup,
} from './runtime-chat-view.js';
import { providerDialog } from './runtime-chat-dialog.js';

interface ChatHooks {
    toast(message: string): void;
    openDialog(title: string, html: string): void;
    syncOffice(runningAgents: AgentID[]): void;
    focusAgent(id: AgentID, revealChat?: boolean): void;
}

interface PendingSend {
    events: RunEvent[];
}

export class RuntimeChat {
    private selectedAgent: AgentID = 'black';
    private selectedSessionID = '';
    private selectionMade = false;
    private readonly selectionKey = 'clawen.ui.selected-session';
    private setups = new Map<AgentID, NewSessionSetup>();
    private creating = false;
    private picking = false;
    private checkingProviders = false;
    private sessions = new Map<string, ChatSession>();
    private messages = new Map<string, ChatMessage[]>();
    private providers: Provider[] = [];
    private pendingSends = new Map<string, PendingSend>();
    private localTurns = new Map<string, string>();
    private cancelPending = new Set<string>();
    private drafts = new Map<string, string>();
    private loading = new Set<string>();
    private errors = new Map<string, string>();
    private historyRequests = new Map<string, number>();
    private historyTimers = new Map<string, number>();
    private visibleRenderTimer?: number;
    private queuedVisible?: { sessionID: string; message: ChatMessage };
    private sessionRequest = 0;
    private statusRevision = 0;
    private sessionStatuses = new Map<string, { status: RunStatus; revision: number; volatile: boolean }>();
    private initialized = false;
    private eventsConnected = false;
    private initializationError = '';

    constructor(
        private readonly binding: RuntimeBinding,
        private readonly agents: AgentIdentity[],
        private readonly hooks: ChatHooks,
    ) {}

    async start(): Promise<void> {
        configureRuntimeChrome();
        this.eventsConnected = !!subscribeToRuns(event => this.onRunEvent(event));

        if (!this.eventsConnected) {
            this.initializationError = 'Không thể kết nối luồng sự kiện của runtime.';
        }

        element('conversationList').addEventListener('click', event => {
            const row = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-session]');
            if (row?.dataset.session) void this.selectSession(row.dataset.session);
        });

        element('agentsRoster').addEventListener('click', event => {
            const item = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-agent]');
            const id = item?.dataset.agent as AgentID;
            if (AGENT_IDS.includes(id)) this.selectAgent(id);
        });

        element('runtimeAgentOptions').addEventListener('click', event => {
            const option = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-pick-agent]');
            const id = option?.dataset.pickAgent as AgentID;
            if (!AGENT_IDS.includes(id)) return;

            element<HTMLDetailsElement>('runtimeAgentMenu').open = false;
            this.openNewSession(id);
        });

        element('runtimeProviderOptions').addEventListener('click', event => {
            const option = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-pick-provider]');
            if (!option || option.disabled) return;

            const config = this.setup();
            config.provider = option.dataset.pickProvider || '';
            element<HTMLDetailsElement>('runtimeProviderMenu').open = false;
            this.renderChat();
        });

        const menus = ['runtimeAgentMenu', 'runtimeProviderMenu'].map(id => element<HTMLDetailsElement>(id));

        for (const menu of menus) {
            menu.addEventListener('toggle', () => {
                if (menu.open) menus.filter(item => item !== menu).forEach(item => { item.open = false; });
            });
        }

        document.addEventListener('pointerdown', event => {
            for (const menu of menus) {
                if (!menu.contains(event.target as Node)) menu.open = false;
            }
        });

        element('runtimePick').addEventListener('click', () => void this.pickWorkspace());
        element('runtimeProviderRefresh').addEventListener('click', () => void this.checkProviders());
        element('runtimeOpenTerminal').addEventListener('click', () => element<HTMLButtonElement>('terminalButton').click());
        element('runtimeCancel').addEventListener('click', () => void this.cancel());

        // Tick only the selected running message's elapsed label; no provider/database polling.
        window.setInterval(() => {
            if (this.currentSession()?.status !== 'running') return;

            const running = this.messages.get(this.selectedSessionID)?.find(
                message => message.role === 'assistant' && message.status === 'running',
            );
            updateRunningDuration(running);
        }, 1000);

        this.renderChat();
        this.syncOffice();

        try {
            await Promise.all([this.refreshProviders(), this.refreshSessions()]);
        } catch (error) {
            this.initializationError = errorText(error);
        } finally {
            this.initialized = true;
        }

        this.renderChat();
        await this.loadSelectedHistory();
    }

    renderList(query: string): void {
        renderRoster(this.agents, this.selectedAgent, this.selectedSessionID, this.allSessions(), this.providers, query);
    }

    private currentAgent(): AgentIdentity {
        return this.agents.find(item => item.id === this.selectedAgent)!;
    }

    private setup(): NewSessionSetup {
        let config = this.setups.get(this.selectedAgent);

        if (!config) {
            config = { provider: '', workingDir: '' };
            this.setups.set(this.selectedAgent, config);
        }

        if (!config.provider) config.provider = this.providers.find(provider => provider.installed)?.id || '';
        return config;
    }

    renderChat(): void {
        const agent = this.currentAgent();
        const session = this.currentSession();
        renderSessionHeader(agent, session, this.providers);

        if (!session) renderSetup(this.agents, agent, this.providers, this.setup());

        const draft = element<HTMLTextAreaElement>('draft');
        draft.placeholder = session ? 'Nhắn ' + agent.name + '…' : 'Bạn muốn agent làm gì?';
        draft.value = this.drafts.get(this.draftKey()) || '';

        this.renderTranscript();
        this.updateComposer();
        this.renderCurrentRoster();
    }

    selectAgent(id: AgentID): void {
        if (this.selectedAgent === id && this.selectionMade) return;

        this.updateDraft();
        this.selectedAgent = id;
        this.selectionMade = true;
        this.selectedSessionID = this.allSessions().find(session => session.agentId === id)?.id || '';
        this.saveSelection();
        this.hooks.focusAgent(id);
        this.renderChat();
        void this.loadSelectedHistory();
    }

    async selectSession(id: string): Promise<void> {
        const session = this.sessions.get(id);
        if (!session || id === this.selectedSessionID) return;

        this.updateDraft();
        this.selectedAgent = session.agentId;
        this.selectedSessionID = session.id;
        this.selectionMade = true;
        this.saveSelection();
        this.hooks.focusAgent(session.agentId);
        this.renderChat();
        await this.loadHistory(id);
    }

    updateDraft(): void {
        this.drafts.set(this.draftKey(), element<HTMLTextAreaElement>('draft').value);
        this.updateComposer();
    }

    syncOffice(): void {
        const running = new Set(
            [...this.sessions.values()]
                .filter(session => session.status === 'running')
                .map(session => session.agentId),
        );
        const runningAgents = AGENT_IDS.filter(id => running.has(id));

        this.hooks.syncOffice(runningAgents);
        element('officeStatus').textContent = runningAgents.length
            ? runningAgents.length + ' đang làm việc'
            : 'Không có tác vụ đang chạy';
        element('activityText').textContent = runningAgents.length
            ? this.agents.filter(agent => running.has(agent.id)).map(agent => agent.name).join(', ')
            : 'Sẵn sàng nhận việc';
    }

    openNewSession(agentId: AgentID = this.selectedAgent): void {
        this.updateDraft();
        this.selectedAgent = agentId;
        this.selectedSessionID = '';
        this.selectionMade = true;
        this.saveSelection();
        this.hooks.focusAgent(agentId);
        this.renderChat();
        element<HTMLTextAreaElement>('draft').focus();
    }

    private async pickWorkspace(): Promise<void> {
        if (this.picking || this.currentSession()) return;

        const config = this.setup();
        this.picking = true;
        this.updateComposer();

        try {
            const path = await this.binding.PickWorkspace();
            if (path) config.workingDir = path;
        } catch (error) {
            this.hooks.toast(errorText(error));
        } finally {
            this.picking = false;
            this.renderChat();
        }
    }

    private async checkProviders(): Promise<void> {
        if (this.checkingProviders) return;

        const button = element<HTMLButtonElement>('runtimeProviderRefresh');
        this.checkingProviders = true;
        button.disabled = true;
        button.textContent = 'Đang kiểm tra…';

        try {
            await this.refreshProviders();
        } catch (error) {
            this.hooks.toast(errorText(error));
        } finally {
            this.checkingProviders = false;
            button.disabled = false;
            button.textContent = 'Kiểm tra lại';
        }
    }

    async showProviders(): Promise<void> {
        await providerDialog(this.binding, this.hooks.openDialog,
            () => void this.openNewSession(), providers => this.setProviders(providers));
    }

    async send(): Promise<void> {
        const prompt = element<HTMLTextAreaElement>('draft').value.trim();
        if (!this.initialized || !this.eventsConnected || !prompt) return;

        let session = this.currentSession();

        if (!session) {
            if (!this.canCreate()) return;

            session = await this.createForPrompt(prompt);
            if (!session) return;
        }

        if (session.status === 'running' || this.pendingSends.has(session.id) || this.loading.has(session.id)) return;

        const provider = this.providers.find(item => item.id === session.provider);
        if (!provider?.installed) {
            this.hooks.toast('CLI của hội thoại chưa khả dụng.');
            return;
        }

        const pending: PendingSend = { events: [] };
        this.pendingSends.set(session.id, pending);
        this.errors.delete(session.id);
        this.updateComposer();

        try {
            const turn = await this.binding.Send(session.id, prompt);
            this.drafts.delete(session.id);

            if (this.currentSession()?.id === session.id) {
                element<HTMLTextAreaElement>('draft').value = '';
            }

            const events = pending.events.filter(event => event.turnId === turn.id);
            const terminal = events.some(event => isTerminal(event.status));

            if (terminal) {
                await this.loadHistory(session.id);
                return;
            }

            this.mergeMessages(session.id, [turn.user, turn.assistant]);
            this.localTurns.set(session.id, turn.id);

            for (const event of events) this.applyDelta(event);

            if (turn.assistant.status === 'running') this.setStatus(session.id, 'running');
        } catch (failure) {
            this.errors.set(session.id, errorText(failure));
            this.hooks.toast(errorText(failure));
            void this.refreshSessionsSafely();
        } finally {
            this.pendingSends.delete(session.id);
            this.renderIfSelected(session.id);
            this.renderCurrentRoster();
            this.syncOffice();
        }
    }

    private canCreate(): boolean {
        const config = this.setup();
        return !this.creating && !this.picking && !!config.workingDir
            && this.providers.some(provider => provider.id === config.provider && provider.installed);
    }

    private async createForPrompt(prompt: string): Promise<ChatSession | undefined> {
        const agentId = this.selectedAgent;
        const config = { ...this.setup() };
        const key = this.draftKey();
        this.creating = true;
        this.updateComposer();

        try {
            const title = prompt.replace(/\s+/g, ' ').slice(0, 96);
            const session = await this.binding.CreateSession({ ...config, agentId, title });

            this.sessionRequest++;
            this.sessions.set(session.id, session);
            this.messages.set(session.id, []);
            this.drafts.set(session.id, prompt);
            if ((this.drafts.get(key) || '').trim() === prompt) this.drafts.delete(key);

            if (!this.currentSession() && this.selectedAgent === agentId) {
                this.selectedSessionID = session.id;
                this.saveSelection();
            }

            this.renderChat();
            return session;
        } catch (error) {
            this.hooks.toast(errorText(error));
            return undefined;
        } finally {
            this.creating = false;
            this.updateComposer();
        }
    }

    private async cancel(): Promise<void> {
        const session = this.currentSession();

        if (session?.status !== 'running' || this.cancelPending.has(session.id)) return;

        this.cancelPending.add(session.id);
        this.updateComposer();

        try {
            await this.binding.Cancel(session.id);
        } catch (failure) {
            this.hooks.toast(errorText(failure));
        } finally {
            this.cancelPending.delete(session.id);
            this.updateComposer();
        }
    }

    private allSessions(): ChatSession[] {
        return [...this.sessions.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    }

    private currentSession(): ChatSession | undefined {
        return this.sessions.get(this.selectedSessionID);
    }

    private draftKey(): string {
        return this.currentSession()?.id || 'new:' + this.selectedAgent;
    }

    private saveSelection(): void {
        try {
            localStorage.setItem(this.selectionKey, this.selectedSessionID || 'new:' + this.selectedAgent);
        } catch {
            // Selection persists where local storage is available.
        }
    }

    private ensureSelectedSession(): void {
        if (this.currentSession()) return;

        this.selectedSessionID = '';
        if (this.selectionMade) return;

        let saved = '';
        try { saved = localStorage.getItem(this.selectionKey) || ''; } catch {}

        const newAgent = saved.startsWith('new:') ? saved.slice(4) as AgentID : undefined;
        if (newAgent && AGENT_IDS.includes(newAgent)) {
            this.selectionMade = true;
            this.selectedAgent = newAgent;
            this.hooks.focusAgent(newAgent, false);
            return;
        }

        const session = this.sessions.get(saved) || this.allSessions()[0];
        if (!session) return;

        this.selectedSessionID = session.id;
        this.selectedAgent = session.agentId;
        this.saveSelection();
        this.hooks.focusAgent(session.agentId, false);
    }

    private setProviders(providers: Provider[]): void {
        this.providers = providers;

        if (!this.currentSession()) renderSetup(this.agents, this.currentAgent(), providers, this.setup());

        this.updateComposer();
    }

    private async refreshProviders(): Promise<void> {
        this.setProviders(await this.binding.ListProviders() ?? []);
    }

    private async refreshSessions(): Promise<void> {
        const request = ++this.sessionRequest;
        const revision = this.statusRevision;
        const sessions = await this.binding.ListSessions('') ?? [];

        if (request !== this.sessionRequest) return;

        this.sessions = new Map(sessions.map(session => {
            const event = this.sessionStatuses.get(session.id);

            const preserve = event && (event.revision > revision || (event.volatile && session.status === 'running'));

            return [session.id, preserve ? { ...session, status: event.status } : session];
        }));

        this.ensureSelectedSession();
        this.renderChat();
        this.syncOffice();
    }

    private async refreshSessionsSafely(): Promise<void> {
        try {
            await this.refreshSessions();
        } catch (error) {
            this.hooks.toast(errorText(error));
        }
    }

    private async loadSelectedHistory(): Promise<void> {
        const session = this.currentSession();

        if (session) await this.loadHistory(session.id);
    }

    private async loadHistory(sessionID: string): Promise<void> {
        // Locally started running turns already have complete cached history and serial deltas.
        // A concurrent database snapshot could otherwise duplicate text.
        if (this.localTurns.has(sessionID)) return;

        const request = (this.historyRequests.get(sessionID) ?? 0) + 1;
        this.historyRequests.set(sessionID, request);
        this.loading.add(sessionID);
        this.renderIfSelected(sessionID);

        try {
            const messages = await this.binding.ListMessages(sessionID) ?? [];

            if (this.historyRequests.get(sessionID) !== request) return;

            this.messages.set(sessionID, messages.sort((left, right) => left.sequence - right.sequence));
            if (!this.sessionStatuses.get(sessionID)?.volatile) this.errors.delete(sessionID);
        } catch (failure) {
            if (this.historyRequests.get(sessionID) === request) this.errors.set(sessionID, errorText(failure));
        } finally {
            if (this.historyRequests.get(sessionID) === request) {
                this.loading.delete(sessionID);
                this.renderIfSelected(sessionID);
            }
        }
    }

    private mergeMessages(sessionID: string, messages: ChatMessage[]): void {
        const existing = new Map((this.messages.get(sessionID) ?? []).map(message => [message.id, message]));

        for (const message of messages) existing.set(message.id, { ...message });

        this.messages.set(sessionID, [...existing.values()].sort((left, right) => left.sequence - right.sequence));
    }

    private setStatus(sessionID: string, status: RunStatus, volatile = false): void {
        const session = this.sessions.get(sessionID);
        this.sessionStatuses.set(sessionID, { status, revision: ++this.statusRevision, volatile });

        if (session) this.sessions.set(sessionID, { ...session, status });
    }

    private applyDelta(event: RunEvent): ChatMessage | undefined {
        if (event.kind !== 'delta' || !event.delta) return;

        const message = this.messages.get(event.sessionId)?.find(
            item => item.turnId === event.turnId && item.role === 'assistant' && item.status === 'running',
        );

        if (message) message.content += event.delta;

        return message;
    }

    private scheduleHistory(sessionID: string): void {
        if (this.historyTimers.has(sessionID)) return;

        const timer = window.setTimeout(() => {
            this.historyTimers.delete(sessionID);
            void this.loadHistory(sessionID);
        }, 160);

        this.historyTimers.set(sessionID, timer);
    }

    private queueVisibleMessage(sessionID: string, message: ChatMessage): void {
        // Cache text immediately; a token burst needs one Markdown render, not one per token.
        this.queuedVisible = { sessionID, message };
        if (this.visibleRenderTimer !== undefined) return;

        this.visibleRenderTimer = window.setTimeout(() => {
            const queued = this.queuedVisible;
            this.visibleRenderTimer = undefined;
            this.queuedVisible = undefined;

            if (!queued || this.currentSession()?.id !== queued.sessionID
                || this.localTurns.get(queued.sessionID) !== queued.message.turnId) return;

            if (!updateVisibleMessage(queued.message)) this.renderTranscript();
        }, 64);
    }

    private cancelVisibleMessage(sessionID?: string): void {
        if (sessionID && this.queuedVisible?.sessionID !== sessionID) return;

        window.clearTimeout(this.visibleRenderTimer);
        this.visibleRenderTimer = undefined;
        this.queuedVisible = undefined;
    }

    private onRunEvent(event: RunEvent): void {
        if (!event || !AGENT_IDS.includes(event.agentId) || !event.sessionId || !event.turnId) return;

        const pending = this.pendingSends.get(event.sessionId);
        if (pending) pending.events.push(event);

        if (event.status) this.setStatus(event.sessionId, event.status, event.kind === 'error');

        if (event.error) this.errors.set(event.sessionId, event.error);

        if (event.kind === 'delta') {
            if (pending) return;

            const selected = this.currentSession()?.id === event.sessionId;

            if (this.localTurns.get(event.sessionId) === event.turnId) {
                const message = this.applyDelta(event);
                if (selected && message) this.queueVisibleMessage(event.sessionId, message);
            } else if (selected) {
                this.scheduleHistory(event.sessionId);
            }

            return;
        }

        if (isTerminal(event.status)) {
            this.cancelVisibleMessage(event.sessionId);
            this.localTurns.delete(event.sessionId);
            window.clearTimeout(this.historyTimers.get(event.sessionId));
            this.historyTimers.delete(event.sessionId);
            void this.loadHistory(event.sessionId);
            void this.refreshSessionsSafely();
        }

        this.renderIfSelected(event.sessionId);

        if (event.status) {
            this.renderCurrentRoster();
            this.syncOffice();
        }
    }

    private renderIfSelected(sessionID: string): void {
        if (this.currentSession()?.id !== sessionID) return;

        this.renderTranscript();
        this.updateComposer();
    }

    private renderTranscript(): void {
        this.cancelVisibleMessage();
        const session = this.currentSession();
        const id = session?.id || '';
        renderMessages(this.messages.get(id) ?? [], this.currentAgent(),
            !this.initialized || this.loading.has(id), this.errors.get(id) || this.initializationError, !session);
    }

    private updateComposer(): void {
        const session = this.currentSession();
        const id = session?.id || '';
        const pending = this.pendingSends.has(id);
        const running = session?.status === 'running';
        const draft = element<HTMLTextAreaElement>('draft');
        const send = element<HTMLButtonElement>('sendButton');
        const cancel = element<HTMLButtonElement>('runtimeCancel');
        const config = this.setup();
        const providerID = session?.provider || config.provider;
        const installed = this.providers.some(provider => provider.id === providerID && provider.installed);
        const newSessionBusy = !session && (this.creating || this.picking);
        const available = session ? installed : this.canCreate();

        draft.disabled = !this.initialized || pending || newSessionBusy;
        send.disabled = !this.initialized || !this.eventsConnected || pending || running
            || this.loading.has(id) || !available || !draft.value.trim();
        send.classList.toggle('ready', !send.disabled);
        cancel.hidden = !running;
        cancel.disabled = this.cancelPending.has(id);
        element<HTMLButtonElement>('runtimePick').disabled = newSessionBusy;
        const missingCLI = this.initialized && !installed;
        element('runtimeAvailability').hidden = !missingCLI;
        const installedAny = this.providers.some(provider => provider.installed);
        element('runtimeAvailabilityTitle').textContent = session ? 'CLI của hội thoại chưa khả dụng'
            : installedAny ? 'Chọn CLI đã cài' : 'Chưa cài CLI';
        element('runtimeAvailabilityHint').textContent = session
            ? 'Cài lại CLI của hội thoại rồi kiểm tra, hoặc tạo hội thoại mới.'
            : installedAny ? 'Chọn provider khả dụng, hoặc kiểm tra CLI đã cài.'
            : 'Cài Codex hoặc Claude Code và đăng nhập trong Terminal, rồi kiểm tra lại. Clawen không tự cài đặt.';

        let status = 'Sẵn sàng gửi';
        if (!this.initialized) status = 'Đang kết nối runtime…';
        else if (!this.eventsConnected) status = 'Không thể nhận sự kiện runtime';
        else if (pending || newSessionBusy) status = 'Đang chuẩn bị…';
        else if (!installed) status = 'CLI chưa khả dụng';
        else if (!session && !config.workingDir) status = 'Chọn thư mục làm việc trước khi gửi';
        else if (session) status = statusLabel(session.status);

        element('chatStatus').textContent = status;
        element('chatStatus').parentElement!.classList.toggle('runtime-running', running);
    }

    private renderCurrentRoster(): void {
        this.renderList(element<HTMLInputElement>('searchInput').value.toLocaleLowerCase().trim());
    }
}
