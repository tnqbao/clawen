import {
    AGENT_IDS, errorText, isTerminal, subscribeToRuns,
    type AgentID, type AgentIdentity, type ChatMessage, type ChatSession,
    type Provider, type RunEvent, type RunStatus, type RuntimeBinding,
} from './runtime-client.js';
import {
    configureRuntimeChrome, element, renderMessages, renderRoster, renderSessionHeader, statusLabel, updateVisibleMessage,
} from './runtime-chat-view.js';
import { newSessionDialog, providerDialog } from './runtime-chat-dialog.js';

interface ChatHooks {
    toast(message: string): void;
    openDialog(title: string, html: string): void;
    syncOffice(runningAgents: AgentID[]): void;
}

interface PendingSend {
    events: RunEvent[];
}

export class RuntimeChat {
    private selectedAgent: AgentID = 'black';
    private selectedSessions = new Map<AgentID, string>();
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

        element<HTMLSelectElement>('runtimeSession').addEventListener('change', event => {
            void this.selectSession((event.target as HTMLSelectElement).value);
        });

        element('runtimeCancel').addEventListener('click', () => void this.cancel());
        element('runtimeNewSession').addEventListener('click', () => void this.openNewSession());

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

    renderList(query: string, team: string): void {
        renderRoster(this.agents, this.selectedAgent, this.allSessions(), query, team);
    }

    renderChat(): void {
        const agent = this.agents.find(item => item.id === this.selectedAgent)!;
        const session = this.currentSession();

        renderSessionHeader(agent, session, this.agentSessions(), this.providers);

        const draft = element<HTMLTextAreaElement>('draft');
        draft.placeholder = session ? 'Nhắn ' + agent.name + '…' : 'Tạo hội thoại để bắt đầu…';
        draft.value = this.drafts.get(this.draftKey()) || '';

        this.renderTranscript();
        this.updateComposer();
        this.renderCurrentRoster();
    }

    selectAgent(id: AgentID): void {
        if (this.selectedAgent === id) return;

        this.updateDraft();
        this.selectedAgent = id;
        this.ensureSelectedSession();
        this.renderChat();
        void this.loadSelectedHistory();
    }

    async selectSession(id: string): Promise<void> {
        const session = this.sessions.get(id);

        if (!session || session.agentId !== this.selectedAgent) {
            this.renderChat();
            return;
        }

        this.updateDraft();
        this.selectedSessions.set(this.selectedAgent, id);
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

    async openNewSession(): Promise<void> {
        const agent = this.agents.find(item => item.id === this.selectedAgent)!;

        await newSessionDialog(this.binding, agent, this.hooks.openDialog,
            providers => this.setProviders(providers),
            session => {
                this.updateDraft();
                this.sessionRequest++;
                this.sessions.set(session.id, session);
                this.selectedSessions.set(agent.id, session.id);
                this.messages.set(session.id, []);
                this.renderChat();
                this.syncOffice();
                element<HTMLTextAreaElement>('draft').focus();
            });
    }

    async showProviders(): Promise<void> {
        await providerDialog(this.binding, this.hooks.openDialog,
            () => void this.openNewSession(), providers => this.setProviders(providers));
    }

    async send(): Promise<void> {
        const session = this.currentSession();
        const prompt = element<HTMLTextAreaElement>('draft').value.trim();

        if (!this.initialized || !this.eventsConnected || !session || !prompt) return;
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

    private agentSessions(): ChatSession[] {
        return this.allSessions().filter(session => session.agentId === this.selectedAgent);
    }

    private currentSession(): ChatSession | undefined {
        return this.sessions.get(this.selectedSessions.get(this.selectedAgent) ?? '');
    }

    private draftKey(): string {
        return this.currentSession()?.id || 'new:' + this.selectedAgent;
    }

    private ensureSelectedSession(): void {
        if (this.currentSession()) return;

        const session = this.agentSessions()[0];
        if (session) this.selectedSessions.set(this.selectedAgent, session.id);
    }

    private setProviders(providers: Provider[]): void {
        this.providers = providers;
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
                if (selected && message && !updateVisibleMessage(message)) this.renderTranscript();
            } else if (selected) {
                this.scheduleHistory(event.sessionId);
            }

            return;
        }

        if (isTerminal(event.status)) {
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
        const id = this.currentSession()?.id || '';
        renderMessages(this.messages.get(id) ?? [], !this.initialized || this.loading.has(id),
            this.errors.get(id) || this.initializationError);
    }

    private updateComposer(): void {
        const session = this.currentSession();
        const id = session?.id || '';
        const pending = this.pendingSends.has(id);
        const running = session?.status === 'running';
        const draft = element<HTMLTextAreaElement>('draft');
        const send = element<HTMLButtonElement>('sendButton');
        const cancel = element<HTMLButtonElement>('runtimeCancel');
        const installed = this.providers.some(provider => provider.id === session?.provider && provider.installed);

        draft.disabled = !session || pending;
        send.disabled = !this.initialized || !this.eventsConnected || !session || pending || running
            || this.loading.has(id) || !installed || !draft.value.trim();
        send.classList.toggle('ready', !send.disabled);
        cancel.hidden = !running;
        cancel.disabled = this.cancelPending.has(id);
        element('chatStatus').textContent = pending ? 'Đang gửi…' : session
            ? (installed ? statusLabel(session.status) : 'CLI chưa cài hoặc không khả dụng')
            : (this.initialized ? 'Chưa có hội thoại' : 'Đang kết nối runtime…');
        element('chatStatus').parentElement!.classList.toggle('runtime-running', running);
    }

    private renderCurrentRoster(): void {
        this.renderList(
            element<HTMLInputElement>('searchInput').value.toLocaleLowerCase().trim(),
            document.querySelector<HTMLElement>('.team[data-team-active="true"]')?.dataset.team || '',
        );
    }
}
