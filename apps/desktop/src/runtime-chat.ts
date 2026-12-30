import { showProjectHistorySearch, type HistorySearchHit } from './project-history-search.js';
import { showProjectMemory, renderContextAttachments, type ContextSelection, type ContextRef } from './project-memory.js';
import { translate } from './i18n.js';
import { copyConversation, forkAvailability, forkPreview, revalidateFork, type ForkContext, type ForkPreview } from './chat-fork.js';
import { renderForkControls, renderForkOrigin, showForkDialog } from './chat-fork-view.js';
import { forkLabels } from './chat-fork-labels.js';
import { copyText } from './runtime-code.js';
import { conversationTitle } from './conversation-title.js';
import { allowsSelection, MODEL_EFFORT_CHANGE, modelAction, selectedModelOptions, type ModelCapabilities, type PickerState } from './runtime-model-picker.js';
import { handleComposerKey } from './composer-keyboard.js';
import { dispatchShortcuts, shortcutLabel, workspaceShortcutBlocked } from './shortcuts.js';
import {
    errorText, isPersonalConversation, isTerminal, providerAvailable, subscribeToRuns,
    type AgentID, type AgentIdentity, type ChatMessage, type ChatSession,
    type Provider, type RunEvent, type RunStatus, type RuntimeBinding,
} from './runtime-client.js';
import {
    configureRuntimeChrome, element, renderMessages, renderSidebar, statusLabel,
    updateVisibleMessage, updateVisibleTools, updateRunningDuration,
} from './runtime-chat-view.js';
import { ToolActivityIndex } from './runtime-tools.js';
import { officeToolDisplay } from './tool-display.js';
import type { StoredProject, StoredWorkspace } from './roster-client.js';
import { DeskReadiness, type SummonCommand } from './runtime-summon.js';
import { PaneWorkspace, type ChatPane, type ChatTab, type SplitDirection } from './runtime-workspace.js';
import { EMPTY_AGENT, loadRoster, officeRoster, type OfficeAgent, type OfficeWork } from './runtime-roster.js';
import { LeadChat } from './lead-chat.js';
import { RemoteChatHosts } from './remote-chat-hosts.js';
import { createEmptyWorkspace, createPaneView, renderPaneContext, renderTabs, updateComposer, updateComposerDraft, type PaneView } from './runtime-pane-view.js';

interface ChatHooks {
    toast(message: string): void;
    openDialog(title: string, html: string): void;
    syncOffice(agents: OfficeAgent[]): void;
    focusAgent(id: AgentID, revealChat?: boolean): void;
    summon(command: SummonCommand): void;
}

interface QueuedPrompt {
    pane: ChatPane;
    tab: ChatTab;
    prompt: string;
    retry: boolean;
    dispatching: boolean;
    teamPlan: boolean;
    autoDispatchReadOnly: boolean;
    contextRefs?: ContextRef[];
    contextProjectId?: string;
}

interface PendingSend {
    events: RunEvent[];
}

interface VisibleUpdate {
    timer: number;
    message?: ChatMessage;
    toolTurns: Set<string>;
}

const STREAM_RENDER_DELAY_MS = 64;
const EMPTY_CONVERSATION: ChatMessage[] = [];
const draftSidebarTitle = (value: string): string => conversationTitle(value);
interface ForkRenderState {
    context: ForkContext;
    transcript: Element | null;
}

function sameForkContext(left: ForkContext, right: ForkContext): boolean {
    return left.session === right.session && left.messages === right.messages && left.busy === right.busy
        && left.supported === right.supported && left.unfinishedTeam === right.unfinishedTeam;
}

export class RuntimeChat {
    private readonly workspace = new PaneWorkspace();
    private readonly views = new Map<string, PaneView>();
    private sidebarTimer?: number;
    private readonly draftCanSend = new WeakMap<PaneView, boolean>();
    private readonly toolActivity = new ToolActivityIndex();
    private readonly scrollPositions = new Map<string, number>();
    private sessions = new Map<string, ChatSession>();
    private providers: Provider[] = [];
    private modelCatalogs = new Map<string, ModelCapabilities>();
    private catalogFailures = new Set<string>();
    private modelSelectionPending = new Set<string>();
    private projects: StoredProject[] = [];
    private workspaces: StoredWorkspace[] = [];
    private messages = new Map<string, ChatMessage[]>();
    private pendingSends = new Map<string, PendingSend>();
    private queuedPrompts = new Map<string, QueuedPrompt>();
    private readonly selectedContext = new Map<string, ContextSelection[]>();
    private localTurns = new Map<string, string>();
    private readonly draftingTurns = new Map<string, string>();
    private creating = new Set<string>();
    private picking = new Set<string>();
    private cancelPending = new Set<string>();
    private loading = new Set<string>();
    private errors = new Map<string, string>();
    private historyRequests = new Map<string, number>();
    private historyTimers = new Map<string, number>();
    private visibleUpdates = new Map<string, VisibleUpdate>();
    private sessionRequest = 0;
    private statusRevision = 0;
    private sessionStatuses = new Map<string, { status: RunStatus; revision: number; volatile: boolean }>();
    private initialized = false;
    private eventsConnected = false;
    private initializationError = '';
    private checkingProviders = false;
    private readonly forking = new Set<string>();
    private readonly forkRenderState = new WeakMap<PaneView, ForkRenderState>();
    private chatVisible = true;
    private readonly desk: DeskReadiness;
    private readonly lead: LeadChat;
    private readonly remote: RemoteChatHosts;

    constructor(
        private readonly binding: RuntimeBinding,
        private readonly agents: AgentIdentity[],
        private readonly hooks: ChatHooks,
    ) {
        this.desk = new DeskReadiness(command => this.hooks.summon(command), () => this.refreshComposers());
        this.lead = new LeadChat(binding, () => {
            this.renderCurrentRoster();
            for (const pane of this.workspace.panes) {
                this.renderTranscript(pane);
                this.renderComposer(pane);
            }
        }, id => void this.openPersistedSession(id), message => this.hooks.toast(message),
            (id, goal) => this.stageDirectRequest(id, goal),
            async id => { await this.loadHistory(id); await this.refreshSessionsSafely(); });
        this.remote = new RemoteChatHosts(binding, () => {
            for (const pane of this.workspace.panes) {
                this.renderContext(pane);
                this.renderComposer(pane);
            }
        });
    }

    canChangeLanguage(): boolean {
        return this.initialized && !this.checkingProviders
            && !this.queuedPrompts.size && !this.pendingSends.size && !this.creating.size
            && !this.picking.size && !this.cancelPending.size && !this.loading.size && !this.modelSelectionPending.size && !this.forking.size
            && !this.localTurns.size && !this.historyTimers.size
            && !this.allSessions().some(session => session.status === 'running');
    }

    setChatVisibility(visible: boolean): void {
        if (visible === this.chatVisible) return;

        this.chatVisible = visible;
        this.syncDesk();
    }

    officeAvailable(): void {
        this.desk.replay();
    }

    officeAgentReady(id: AgentID, token: number): void {
        this.desk.ready(id, token);
        void this.dispatchQueued();
    }

    private refreshComposers(): void {
        for (const pane of this.workspace.panes) this.renderComposer(pane);
    }

    private syncDesk(): void {
        const tab = this.workspace.active();
        this.desk.focus(this.firstQueued()?.tab.agentId || (this.chatVisible && tab && !tab.placeholder && !this.session(tab)?.teamManaged ? this.agent(tab).id : ''));
    }

    private touchDesk(pane: ChatPane): void {
        if (this.firstQueued()) return;

        const tab = this.workspace.active(pane);
        if (this.chatVisible && !tab.placeholder && !this.session(tab)?.teamManaged && this.workspace.focusedPaneID === pane.id) {
            this.desk.touch(this.agent(tab).id);
        }
    }

    private releaseDeskIfIdle(): void {
        const tab = this.workspace.active();
        const session = tab ? this.session(tab) : undefined;
        const busy = !!tab && (this.creating.has(tab.id) || this.picking.has(tab.id)
            || !!session && (session.status === 'running' || this.pendingSends.has(session.id)));
        this.desk.checkTimeout();
        const queued = this.firstQueued();
        if (queued) {
            if (!queued.dispatching && this.desk.state(queued.tab.agentId) === 'unconfirmed') {
                this.removeQueued(queued);
                this.hooks.toast(translate('runtime_chat_the_agent_has_not_confirmed_its_return'));
            }
            return;
        }

        this.desk.releaseIdle(!busy && (!tab || !this.workspace.draft(tab)));
    }

    async start(): Promise<void> {
        configureRuntimeChrome();
        window.dispatchEvent(new CustomEvent('clawen:runtime-starting'));
        this.eventsConnected = !!subscribeToRuns(event => this.onRunEvent(event));

        if (!this.eventsConnected) this.initializationError = translate('runtime_chat_unable_to_connect_to_the_runtime_event');

        this.workspace.setRoster(this.agents.map(agent => agent.id));
        this.bindUI();
        this.renderChat();
        this.syncOffice();

        try {
            await this.refreshRoster(false);
            await Promise.all([this.refreshProviders(), this.refreshSessions()]);
        } catch (error) {
            this.initializationError = errorText(error);
        } finally {
            this.initialized = true;
        }

        this.workspace.restore(this.allSessions());
        void this.remote.refresh();
        this.lead.start();
        this.renderChat();
        this.hooks.focusAgent(this.workspace.active()?.agentId ?? '', false);

        // At most the two visible panes load their history; the sidebar is a single batch.
        await this.loadActiveHistories();
        this.syncOffice();
        window.dispatchEvent(new CustomEvent('clawen:runtime-ready', {
            detail: { ready: !this.initializationError && this.eventsConnected, hasSessions: this.sessions.size > 0 },
        }));
    }

    private bindUI(): void {
        const host = element('paneWorkspace');

        host.addEventListener('pointerdown', event => {
            const pane = this.paneFromEvent(event);
            if (pane) {
                this.focusPane(pane);
                this.touchDesk(pane);
            }
        });

        host.addEventListener('focusin', event => {
            const pane = this.paneFromEvent(event);
            if (pane) {
                this.focusPane(pane);
                this.touchDesk(pane);
            }
        });

        host.addEventListener('input', event => {
            const target = event.target as HTMLTextAreaElement;
            if (target.dataset.part !== 'draft') return;

            const pane = this.paneFromEvent(event);
            if (!pane) return;

            this.onDraftInput(pane, target.value);
        });

        host.addEventListener('keydown', event => {
            const layout = (event.target as HTMLElement).closest<HTMLDetailsElement>('.pane-layout-menu[open], .pane-menu[open], .pane-conversation-menu[open]');
            if (layout && event.key === 'Escape') {
                event.preventDefault();
                layout.open = false;
                layout.querySelector<HTMLElement>('summary')?.focus();
                return;
            }

            if ((event.target as HTMLElement).dataset.part !== 'draft') return;

            handleComposerKey(event, () => {
                const pane = this.paneFromEvent(event);
                if (pane) void this.send(pane);
            });
        });

        host.addEventListener(MODEL_EFFORT_CHANGE, event => {
            const pane = this.paneFromEvent(event);
            if (!pane) return;

            const tab = this.workspace.active(pane);
            const { model } = selectedModelOptions(tab, this.session(tab));
            const effort = (event as CustomEvent<string>).detail;
            void this.selectModelOptions(pane, model, effort);
        });

        host.addEventListener('click', event => {
            const pane = this.paneFromEvent(event);
            const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-action]');
            if (!button || button.disabled) return;
            if (button.dataset.action === 'empty-new-chat') {
                this.openNewSession();
                return;
            }
            if (!pane) return;

            if (button.closest('.pane-layout-menu, .pane-conversation-menu')) this.closeMenus();

            const action = button.dataset.action;
            const tab = this.workspace.active(pane);

            switch (action) {
                case 'activate-tab':
                    this.workspace.activate(pane, button.dataset.tab || '');
                    this.activatePane(pane);
                    break;
                case 'close-tab':
                    this.closeChatTab(pane, button.dataset.tab || '');
                    break;
                case 'next-pane': {
                    const index = this.workspace.panes.findIndex(item => item.id === pane.id);
                    this.activatePane(this.workspace.panes[(index + 1) % this.workspace.panes.length]);
                    break;
                }
                case modelAction.newChat:
                    this.closeMenus();
                    this.openNewSession(tab.agentId, pane);
                    break;
                case 'new-tab':
                    this.openNewSession(tab.agentId, pane);
                    break;
                case 'split-horizontal':
                    this.split('horizontal');
                    break;
                case 'split-vertical':
                    this.split('vertical');
                    break;
                case 'add-pane': {
                    const newPane = this.workspace.addPane();
                    this.renderChat();
                    this.activatePane(newPane);
                    break;
                }
                case 'close-pane':
                    this.closeChatPane(pane);
                    break;
                case 'manage-agents':
                    window.dispatchEvent(new CustomEvent('clawen:manage-agents'));
                    break;
                case 'pick-agent':
                    this.pickAgent(pane, button.dataset.value as AgentID);
                    break;
                case 'discover-remote-cli':
                    if (!this.queuedPrompts.has(tab.id) && !this.creating.has(tab.id) && this.session(tab)?.status !== 'running') void this.remote.probe(tab);
                    break;
                case 'pick-provider':
                    if (this.queuedPrompts.has(tab.id)) break;
                    if (tab.hostId && !this.remote.providers(tab).some(provider => provider.id === button.dataset.value && providerAvailable(provider))) break;
                    if (tab.sessionID || tab.provider === button.dataset.value) { this.closeMenus(); break; }
                    tab.provider = button.dataset.value || '';
                    tab.model = '';
                    tab.effort = '';
                    this.workspace.save();
                    this.renderContext(pane);
                    this.closeMenus();
                    this.renderComposer(pane);
                    break;
                case modelAction.model: {
                    const model = button.dataset.value || '';
                    const previous = selectedModelOptions(tab, this.session(tab));
                    const effort = previous.model === model ? previous.effort : '';
                    void this.selectModelOptions(pane, model, effort);
                    break;
                }
                case 'pick-workspace':
                    if (tab.hostId || this.queuedPrompts.has(tab.id)) break;
                    void this.chooseWorkspace(pane);
                    break;
                case 'call-agent':
                    this.workspace.markOpen(tab);
                    this.activatePane(pane);
                    break;
                case 'permission-settings':
                    this.closeMenus();
                    window.dispatchEvent(new CustomEvent('clawen:open-settings', {
                        detail: { section: 'agents', agentId: button.dataset.permissionAgent },
                    }));
                    break;
                case 'open-team-tasks':
                    window.dispatchEvent(new Event('clawen:open-team-tasks'));
                    break;
                case 'provider-settings':
                    this.showProviders();
                    break;
                case 'refresh-provider':
                    void this.checkProviders();
                    break;
                case 'branch-message':
                    this.confirmFork(pane, button.dataset.message);
                    break;
                case 'duplicate-conversation':
                    this.confirmFork(pane);
                    break;
                case 'copy-conversation':
                    void this.copyTranscript(pane);
                    break;
                case 'retry-turn':
                    void this.retryTurn(pane, button.dataset.turn || '');
                    break;
                case 'send':
                    void this.send(pane);
                    break;
                case 'cancel':
                    void this.cancel(pane);
                    break;
            }
        });

        element('conversationList').addEventListener('click', event => {
            const targetButton = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
            if (!targetButton) return;

            if (targetButton.dataset.action === 'project-history-search') {
                event.preventDefault();
                const project = this.projects.find(item => item.id === targetButton.dataset.project);
                const search = this.binding.SearchProjectHistory;
                if (!project || !search) {
                    this.hooks.toast(translate('history_search_error'));
                    return;
                }
                showProjectHistorySearch(project, input => search.call(this.binding, input),
                    hit => void this.openPersistedSession(hit.sessionId, project.id, hit.messageId),
                    this.binding.SendWithContext ? (hit, query) => this.addContext({projectId: project.id,
                        ref:{kind:'message',id:hit.messageId,revision:hit.revision || '',query}, title:hit.title,body:hit.excerpt}) : undefined,
                    this.binding.SaveProjectMemory ? hit => this.openProjectMemory(project, hit) : undefined);
                return;
            }
            if (targetButton.dataset.action === 'project-memory') {
                event.preventDefault();
                const project = this.projects.find(item => item.id === targetButton.dataset.project);
                if (project) this.openProjectMemory(project);
                return;
            }
            if (targetButton.dataset.action === 'project-new-chat') {
                event.preventDefault();
                const workspaceId = targetButton.dataset.workspaceId;
                const agentId = this.workspace.active()?.agentId || this.agents[0]?.id;
                if (workspaceId && agentId) {
                    window.dispatchEvent(new CustomEvent('clawen:lead-chat-open', {detail: {agentId, workspaceId, review: false}}));
                } else {
                    window.dispatchEvent(new CustomEvent('clawen:manage-projects', {detail: {projectId: targetButton.dataset.project}}));
                }
                return;
            }
            if (targetButton.dataset.action === 'team-new-chat') {
                window.dispatchEvent(new CustomEvent('clawen:open-team-tasks', {detail: {newRun: true}}));
                return;
            }
            if (targetButton.dataset.action === 'manage-projects') {
                window.dispatchEvent(new CustomEvent('clawen:manage-projects'));
                return;
            }
            if (targetButton.dataset.action === 'manage-agents') {
                window.dispatchEvent(new CustomEvent('clawen:manage-agents'));
                return;
            }
            if (targetButton.dataset.agentToggle) {
                const expanded = targetButton.getAttribute('aria-expanded') === 'true';
                targetButton.setAttribute('aria-expanded', String(!expanded));
                const group = targetButton.closest<HTMLElement>('.agent-group')!;
                group.dataset.userCollapsed = String(expanded);
                group.querySelector<HTMLElement>('.agent-session-list')!.hidden = expanded;
                return;
            }
            if (targetButton.dataset.newAgentChat) {
                const group = targetButton.closest<HTMLElement>('.agent-group');
                if (group) group.dataset.userCollapsed = 'false';
                this.openNewSession(targetButton.dataset.newAgentChat);
                return;
            }
            if (targetButton.dataset.agent) {
                const group = targetButton.closest<HTMLElement>('.agent-group');
                if (group) group.dataset.userCollapsed = 'false';
                this.selectAgent(targetButton.dataset.agent);
                return;
            }

            if (targetButton.dataset.draftTab) {
                for (const pane of this.workspace.panes) {
                    if (!pane.tabs.some(tab => tab.id === targetButton.dataset.draftTab)) continue;

                    this.workspace.activate(pane, targetButton.dataset.draftTab);
                    this.activatePane(pane);
                    return;
                }

                const pane = this.workspace.reopenDraft(targetButton.dataset.draftTab);
                if (pane) {
                    this.renderChat();
                    this.activatePane(pane);
                }
                return;
            }

            const session = this.sessions.get(targetButton.dataset.session || '');
            if (!session) return;

            let target = this.workspace.focused();
            if (event.shiftKey && target) {
                if (this.workspace.panes.length === 1) target = this.workspace.split('horizontal');
                else target = this.workspace.panes.find(pane => pane.id !== target?.id) || target;
            }

            const pane = this.workspace.openSession(session, target);
            this.renderChat();
            this.activatePane(pane);
        });

        document.addEventListener('keydown', event => {
            if (!this.initialized || !this.chatVisible || workspaceShortcutBlocked(event)) return;

            dispatchShortcuts(event, 'chat', {
                closeChat: () => this.closeFocusedChat(),
                newChat: () => this.openNewSession(),
                nextChat: () => this.cycleChat(1),
                previousChat: () => this.cycleChat(-1),
            });
        });
        document.addEventListener('pointerdown', event => this.closeMenus(event.target as Node));
        window.addEventListener('pagehide', () => this.workspace.flushDrafts());
        window.addEventListener('clawen:providers-changed', () => void this.checkProviders());
        window.addEventListener('clawen:workspace-hosts-changed', () => void this.remote.refresh());
        window.addEventListener('clawen:agent-open', event => {
            const selected = (event as CustomEvent<{id: string}>).detail;
            if (!selected?.id) return;

            const open = () => {
                if (this.agents.some(agent => agent.id === selected.id)) this.selectAgent(selected.id);
            };
            if (this.agents.some(agent => agent.id === selected.id)) open();
            else void this.refreshRoster().then(open).catch(error => this.hooks.toast(errorText(error)));
        });
        window.addEventListener('clawen:lead-chat-open', event => {
            const selected = (event as CustomEvent<{ agentId: string; workspaceId: string; review?: boolean }>).detail;
            if (!selected?.agentId || !selected.workspaceId) return;

            const open = () => {
                const workspace = this.workspaces.find(item => item.id === selected.workspaceId);
                if (!workspace || !this.agents.some(agent => agent.id === selected.agentId)) return;

                this.openProjectChat(selected.agentId, workspace, selected.review);
            };
            void this.refreshRoster().then(open).catch(error => this.hooks.toast(errorText(error)));
        });
        window.addEventListener('clawen:workspace-open', event => {
            const selected = (event as CustomEvent<{id: string; path: string; coordinator?: string}>).detail;
            if (!selected?.id || !selected.path) return;

            const open = () => {
                let pane = this.workspace.focused();
                const active = this.workspace.active();
                const agentId = selected.coordinator || active?.agentId || this.agents[0]?.id || '';
                if (!pane || !active || active.sessionID || active.hostId || this.queuedPrompts.has(active.id) || active.agentId !== agentId) {
                    pane = this.workspace.openNew(agentId, pane);
                    this.renderChat();
                }
                const tab = this.workspace.active(pane);
                tab.workspaceId = selected.id;
                tab.workingDir = selected.path;
                if (selected.coordinator) this.lead.setMode(this.leadContext(tab), 'team');
                this.workspace.save();
                this.activatePane(pane);
                if (selected.coordinator) this.views.get(pane.id)?.draft.focus();
            };
            if (selected.coordinator) void this.refreshRoster(false).then(open).catch(error => this.hooks.toast(errorText(error)));
            else open();
        });
        window.addEventListener('clawen:roster-changed', () => {
            void this.refreshRoster().catch(error => this.hooks.toast(errorText(error)));
        });

        window.setInterval(() => {
            this.releaseDeskIfIdle();
            for (const pane of this.workspace.panes) {
                const session = this.session(this.workspace.active(pane));
                const view = this.views.get(pane.id);
                if (session?.status !== 'running' || !view) continue;

                const running = this.messages.get(session.id)?.find(
                    message => message.role === 'assistant' && message.status === 'running',
                );
                updateRunningDuration(view.transcript, running);
            }
        }, 1000);
    }

    private onDraftInput(pane: ChatPane, value: string): void {
        const tab = this.workspace.active(pane);
        const wasPlaceholder = tab.placeholder;
        const previousTitle = tab.sessionID ? '' : draftSidebarTitle(this.workspace.draft(tab));
        this.workspace.setDraft(tab, value);
        const view = this.views.get(pane.id);
        if (view) updateComposerDraft(view, this.draftCanSend.get(view) || false);

        if (!tab.sessionID && (wasPlaceholder !== tab.placeholder || previousTitle !== draftSidebarTitle(value))) {
            window.clearTimeout(this.sidebarTimer);
            this.sidebarTimer = window.setTimeout(() => this.renderCurrentRoster(), 120);
        }

        if (wasPlaceholder !== tab.placeholder) this.syncOffice();
        this.touchDesk(pane);
    }

    private paneFromEvent(event: Event): ChatPane | undefined {
        const root = (event.target as HTMLElement).closest<HTMLElement>('[data-pane]');
        return this.workspace.pane(root?.dataset.pane || '');
    }

    private closeMenus(except?: Node): void {
        for (const menu of element('paneWorkspace').querySelectorAll<HTMLDetailsElement>('.pane-menu[open], .pane-layout-menu[open], .pane-conversation-menu[open]')) {
            if (!except || !menu.contains(except)) menu.open = false;
        }
    }

    private closeBlocked(tab: ChatTab): boolean {
        if (this.queuedPrompts.has(tab.id)) {
            this.hooks.toast(translate('runtime_chat_cancel_the_queued_message_before_closing_the'));
            return true;
        }

        const session = this.session(tab);
        if (session?.status === 'running' || this.pendingSends.has(session?.id ?? '')) {
            this.hooks.toast(session?.teamManaged
                ? translate('runtime_chat_stop_the_running_team_task_in_team')
                : translate('runtime_chat_stop_the_running_response_before_closing_this'));
            return true;
        }

        if (this.creating.has(tab.id) || this.picking.has(tab.id) || this.modelSelectionPending.has(tab.id)
            || this.forking.has(session?.id ?? '') || this.lead.planning(session?.id ?? '')) {
            this.hooks.toast(translate('runtime_chat_wait_for_the_current_chat_action_to'));
            return true;
        }

        return false;
    }

    private afterClose(): void {
        const activeTabs = new Set(this.workspace.panes.flatMap(pane => pane.tabs.map(tab => tab.id)));
        for (const id of this.selectedContext.keys()) if (!activeTabs.has(id)) this.selectedContext.delete(id);
        this.renderChat();
        const pane = this.workspace.focused();
        if (pane) {
            this.activatePane(pane);
            return;
        }

        this.hooks.focusAgent('', false);
        this.lead.setVisible([]);
        this.syncOffice();
        element('paneWorkspace').querySelector<HTMLElement>('[data-action=empty-new-chat]')?.focus();
    }

    private closeChatTab(pane: ChatPane, tabID: string): void {
        const tab = pane.tabs.find(item => item.id === tabID);
        if (!tab || this.closeBlocked(tab)) return;

        this.workspace.closeTab(pane, tabID);
        this.afterClose();
    }

    private closeChatPane(pane: ChatPane): void {
        if (pane.tabs.some(tab => this.closeBlocked(tab))) return;

        this.workspace.closePane(pane);
        this.afterClose();
    }

    private closeFocusedChat(): void {
        const pane = this.workspace.focused();
        if (pane) this.closeChatTab(pane, this.workspace.active(pane).id);
    }

    private cycleChat(direction: 1 | -1): void {
        const pane = this.workspace.focused();
        if (!pane || pane.tabs.length < 2) return;

        const active = pane.tabs.findIndex(tab => tab.id === pane.activeTabID);
        const index = (active + direction + pane.tabs.length) % pane.tabs.length;
        this.workspace.activate(pane, pane.tabs[index].id);
        this.activatePane(pane);
    }

    private focusPane(pane: ChatPane): void {
        if (this.workspace.focusedPaneID === pane.id) return;

        this.workspace.focus(pane);
        this.renderAllTabs();
        this.renderCurrentRoster();
        this.hooks.focusAgent(this.workspace.active(pane).agentId);
        this.syncOffice();
    }

    private activatePane(pane: ChatPane, messageId?: string): void {
        this.workspace.focus(pane);
        this.hooks.focusAgent(this.workspace.active(pane).agentId);
        this.renderPane(pane);
        this.renderAllTabs();
        this.renderCurrentRoster();
        const sessionId = this.workspace.active(pane).sessionID;
        void this.loadPaneHistory(pane).then(() => {
            if (!messageId || this.workspace.active(pane).sessionID !== sessionId) return;
            this.views.get(pane.id)?.transcript.querySelector('[data-message-id="' + CSS.escape(messageId) + '"]')?.scrollIntoView({block: 'center'});
        });
        this.syncOffice();
        this.touchDesk(pane);
    }

    private split(direction: SplitDirection): void {
        const pane = this.workspace.split(direction);
        this.renderChat();
        this.activatePane(pane);
    }

    private pickAgent(pane: ChatPane, id: AgentID): void {
        if (!this.agents.some(agent => agent.id === id)) return;

        const tab = this.workspace.active(pane);
        if (tab.sessionID || this.queuedPrompts.has(tab.id)) return;

        tab.agentId = id;
        tab.provider = '';
        tab.model = '';
        tab.effort = '';
        this.workspace.markOpen(tab);
        this.workspace.save();
        this.hooks.focusAgent(id);
        this.closeMenus();
        this.renderPane(pane);
        this.syncOffice();
    }

    private async refreshRoster(render = true): Promise<void> {
        const [roster, projects, workspaces] = await Promise.all([
            loadRoster(this.binding), this.binding.ListProjects(), this.binding.ListWorkspaces(''),
        ]);
        this.lead.invalidateRoster();
        this.projects = projects || [];
        this.workspaces = workspaces || [];
        this.agents.splice(0, this.agents.length, ...roster);
        const ids = roster.map(agent => agent.id);
        const available = new Set(ids);
        let removedQueuedPrompt = false;

        // Check before setRoster clears the identity of a deleted agent's draft.
        // The draft itself stays intact; only its outstanding summons is removed.
        for (const queued of this.queuedPrompts.values()) {
            if (queued.dispatching || available.has(queued.tab.agentId)) continue;

            this.queuedPrompts.delete(queued.tab.id);
            removedQueuedPrompt = true;
        }

        this.workspace.setRoster(ids);
        if (render) {
            this.renderChat();
            this.syncOffice();
        }

        if (removedQueuedPrompt) {
            this.hooks.toast(translate('runtime_chat_an_agent_was_removed_its_queued_message'));
            this.advanceQueue();
        }
    }

    private allSessions(): ChatSession[] {
        return [...this.sessions.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    }

    private session(tab: ChatTab): ChatSession | undefined {
        return this.sessions.get(tab.sessionID || '');
    }

    private agent(tab: ChatTab): AgentIdentity {
        return this.agents.find(item => item.id === tab.agentId) || EMPTY_AGENT;
    }

    private provider(tab: ChatTab): Provider | undefined {
        const providers = tab.hostId ? this.remote.providers(tab) : this.providers;
        return providers.find(item => item.id === tab.provider);
    }

    private defaultProvider(tab: ChatTab): void {
        if (!tab.hostId && !tab.provider && !tab.sessionID) {
            const preferred = this.agent(tab).provider;
            tab.provider = preferred || this.providers.find(providerAvailable)?.id || '';
        }
    }

    renderList(query: string): void {
        const tabs = this.workspace.panes.flatMap(pane => pane.tabs);
        const open = new Set(tabs.flatMap(tab => tab.sessionID ? [tab.sessionID] : []));
        const active = this.workspace.active();
        const workspaceProjects = new Map(this.workspaces.map(workspace => [workspace.id, workspace.projectId]));
        const teamIds = this.lead.teamSessionIds();
        const teamTab = (tab: ChatTab) => {
            const mode = this.lead.selectedMode(tab.id, tab.agentId, tab.workspaceId);
            return mode === 'team' || mode === 'auto';
        };
        for (const tab of tabs) if (tab.sessionID && teamTab(tab)) teamIds.add(tab.sessionID);
        const drafts = [...tabs, ...this.workspace.closedDrafts()]
            .filter(tab => !tab.sessionID && !tab.placeholder && tab.agentId).map(tab => ({
            id: tab.id, agentId: tab.agentId, title: draftSidebarTitle(this.workspace.draft(tab)), selected: tab.id === active?.id,
            team: teamTab(tab), projectId: workspaceProjects.get(tab.workspaceId || ''),
        }));
        const sessions = this.allSessions().map(session => !session.teamSource && teamIds.has(session.id)
            ? {...session, teamSource: true} : session);
        const inProject = Boolean(active && (workspaceProjects.get(active.workspaceId || '') || teamTab(active)
            || (active.sessionID && (teamIds.has(active.sessionID) || this.session(active)?.teamSource || this.session(active)?.teamManaged))));
        renderSidebar(this.agents, active?.sessionID || '', inProject ? '' : active?.agentId || '', open,
            sessions, this.providers, query, drafts, this.projects, this.workspaces, active?.workspaceId || '');
    }

    private renderCurrentRoster(): void {
        this.renderList(element<HTMLInputElement>('searchInput').value.toLocaleLowerCase().trim());
    }

    renderChat(): void {
        const host = element('paneWorkspace');
        host.dataset.direction = this.workspace.direction;
        host.dataset.panes = String(this.workspace.panes.length);
        for (const view of this.views.values()) {
            this.rememberScroll(view);
            view.dispose();
        }

        this.views.clear();

        const roots = this.workspace.panes.map(pane => {
            const view = createPaneView(pane);
            view.hostSelect.addEventListener('change', () => {
                const tab = this.workspace.active(pane);
                if (this.queuedPrompts.has(tab.id) || this.creating.has(tab.id) || this.picking.has(tab.id)) return;
                if (!this.remote.select(tab, view.hostSelect.value)) return;
                this.workspace.markOpen(tab);
                this.workspace.save();
                this.renderPane(pane);
                this.syncOffice();
            });
            this.views.set(pane.id, view);
            return view.root;
        });

        host.replaceChildren(...(roots.length ? roots : [createEmptyWorkspace(this.initialized)]));

        for (const pane of this.workspace.panes) this.renderPane(pane);

        this.renderAllTabs();
        this.renderCurrentRoster();
    }

    private renderAllTabs(): void {
        this.syncTerminalWorkspace();
        for (const pane of this.workspace.panes) {
            const view = this.views.get(pane.id);
            if (!view) continue;

            renderTabs(view, pane, pane.id === this.workspace.focusedPaneID,
                this.workspace.panes.length, this.sessions, this.agents);
        }
    }

    private syncTerminalWorkspace(): void {
        const tab = this.workspace.active();
        const workspaceID = tab && !tab.hostId ? this.session(tab)?.workspaceId || tab.workspaceId || '' : '';
        const dock = element('terminalDock');
        if (dock.dataset.workspaceId !== workspaceID) dock.dataset.workspaceId = workspaceID;
    }

    private renderContext(pane: ChatPane): void {
        if (pane.id === this.workspace.focusedPaneID) this.syncTerminalWorkspace();
        const view = this.views.get(pane.id);
        if (!view) return;

        const tab = this.workspace.active(pane);
        this.defaultProvider(tab);
        renderPaneContext(view, {
            tab, session: this.session(tab), agent: this.agent(tab),
            agents: this.agents, providers: tab.hostId ? this.remote.providers(tab) : this.providers,
            modelPickerSupported: !tab.hostId && !!this.binding.ListProviderModelCapabilities,
            remoteHostName: tab.hostId ? this.remote.name(tab) : undefined,
        });
    }

    private rememberScroll(view: PaneView): void {
        const tabID = view.root.dataset.activeTab;
        if (tabID) this.scrollPositions.set(tabID, view.transcript.scrollTop);
    }

    private renderPane(pane: ChatPane): void {
        const view = this.views.get(pane.id);
        if (!view) return;

        const tab = this.workspace.active(pane);
        const changed = view.root.dataset.activeTab !== tab.id;
        if (changed) this.rememberScroll(view);

        view.root.dataset.activeTab = tab.id;
        this.renderContext(pane);
        view.draft.value = this.queuedPrompts.has(tab.id) ? '' : this.workspace.draft(tab);
        this.renderTranscript(pane);
        const position = this.scrollPositions.get(tab.id);
        if (changed && position !== undefined) view.transcript.scrollTop = position;

        this.renderComposer(pane);
        renderTabs(view, pane, pane.id === this.workspace.focusedPaneID,
            this.workspace.panes.length, this.sessions, this.agents);
    }

    private stageDirectRequest(sessionId: string, goal: string): boolean {
        const pane = this.workspace.visibleSession(sessionId);
        if (!pane) return false;

        const tab = this.workspace.active(pane);
        if (this.workspace.draft(tab).trim()) {
            this.hooks.toast(translate('runtime_chat_your_existing_draft_was_kept_clear_it'));
            return false;
        }

        this.lead.setMode(this.leadContext(tab), 'direct');
        this.workspace.setDraft(tab, goal);
        this.workspace.flushDrafts();
        this.renderPane(pane);
        this.views.get(pane.id)?.draft.focus();
        return true;
    }

    private leadContext(tab: ChatTab) {
        const session = this.session(tab);
        return { tabId: tab.id, sessionId: session?.id || '', agent: this.agent(tab),
            workspace: this.workspaces.find(item => item.id === (session?.workspaceId || tab.workspaceId)),
            workingDir: session?.workingDir || tab.workingDir,
            providers: this.providers, managed: session?.teamManaged || !!tab.hostId, selectedProvider: tab.provider, teamSource: session?.teamSource };
    }

    private renderTranscript(pane: ChatPane): void {
        const view = this.views.get(pane.id);
        if (!view) return;

        const tab = this.workspace.active(pane);
        const id = tab.sessionID || '';
        this.cancelVisibleUpdate(id);
        const planTranscript = this.lead.isPlanTranscript(id, this.session(tab)?.teamManaged);
        const messages = planTranscript ? [] : this.messages.get(id) || [];
        renderMessages(view.transcript, messages, this.agent(tab),
            !this.initialized || this.loading.has(id), this.errors.get(id) || this.initializationError, !id, this.toolActivity.byTurn(id), this.queuedPrompts.get(tab.id)?.prompt, this.draftingTurns.get(id), !!this.session(tab)?.teamManaged);
        if (planTranscript) {
            view.transcript.querySelector('.runtime-welcome')?.remove();
            const notice = document.createElement('p');
            notice.className = 'runtime-empty';
            notice.textContent = translate('runtime_chat_structured_plan_review_in_the_source_chat');
            view.transcript.querySelector('.transcript-inner')?.append(notice);
        }
        this.lead.setVisible(this.workspace.panes.map(item => this.workspace.active(item).sessionID || '').filter(Boolean));
        this.lead.render(view.transcript, id, this.agents);
        renderForkOrigin(view.transcript, this.session(tab));
        this.updateForkControls(pane);
    }

    private openProjectMemory(project: StoredProject, seed?: HistorySearchHit): void {
        const { ListProjectMemory, SaveProjectMemory, DeleteProjectMemory, ContextCacheStats } = this.binding;
        if (!ListProjectMemory || !SaveProjectMemory || !DeleteProjectMemory) {
            this.hooks.toast(translate('project_memory_error')); return;
        }
        showProjectMemory(project, {
            ListProjectMemory: id => ListProjectMemory.call(this.binding, id),
            SaveProjectMemory: input => SaveProjectMemory.call(this.binding, input),
            DeleteProjectMemory: (p,id,r) => DeleteProjectMemory.call(this.binding,p,id,r),
            ContextCacheStats: ContextCacheStats ? () => ContextCacheStats.call(this.binding) : undefined,
        }, note => { if (note.sourceSessionId) void this.openPersistedSession(note.sourceSessionId, project.id, note.sourceMessageId); },
        selection => this.addContext(selection), seed);
    }

    private localProject(tab: ChatTab): string {
        const session = this.session(tab);
        if (tab.hostId || session?.hostId || session?.teamManaged || session?.personal) return '';
        return session?.projectId || this.workspaces.find(item => item.id === tab.workspaceId)?.projectId || '';
    }

    private addContext(selection: ContextSelection): boolean {
        const pane = this.workspace.focused();
        const tab = pane && this.workspace.active(pane);
        const session = tab && this.session(tab);
        if (!pane || !tab || !this.binding.SendWithContext || !selection.ref.revision || this.localProject(tab) !== selection.projectId
            || this.queuedPrompts.has(tab.id) || this.creating.has(tab.id) || this.picking.has(tab.id)
            || session?.status === 'running' || this.pendingSends.has(session?.id || '') || this.lead.planning(session?.id || '')) {
            this.hooks.toast(translate('project_context_scope')); return false;
        }
        const selections = (this.selectedContext.get(tab.id) || []).filter(item => item.ref.kind !== selection.ref.kind || item.ref.id !== selection.ref.id);
        if (selections.length >= 3) { this.hooks.toast(translate('project_context_limit')); return false; }
        this.selectedContext.set(tab.id, [...selections, selection]);
        // The control explicitly says Use in Direct chat. No selected context
        // can fall through to Auto, Team, or a different workspace.
        this.lead.setMode(this.leadContext(tab), 'direct');
        this.renderComposer(pane);
        return true;
    }

    private renderComposer(pane: ChatPane): void {
        const view = this.views.get(pane.id);
        if (!view) return;

        const tab = this.workspace.active(pane);
        const session = this.session(tab);
        const id = session?.id || '';
        const queued = this.queuedPrompts.get(tab.id);
        const pending = !!queued || this.creating.has(tab.id) || this.pendingSends.has(id) || this.modelSelectionPending.has(tab.id) || this.forking.has(id);
        const picking = this.picking.has(tab.id);
        const working = session?.status === 'running';
        const provider = this.provider(tab);
        const remoteBlocked = !!session?.remoteResumeBlocked || (!!tab.hostId && session?.status === 'interrupted');
        const available = providerAvailable(provider) && !remoteBlocked;
        const desk = this.desk.state(this.agent(tab).id);
        const mode = this.lead.renderMode(view.leadMode, this.leadContext(tab), pending || working || this.lead.planning(id));
        const teamPrompt = mode.visible && mode.mode !== 'direct';
        const selections = this.selectedContext.get(tab.id) || [];
        const contextValid = !selections.length || (mode.mode === 'direct' && selections.every(item => item.projectId === this.localProject(tab)));
        const destination = translate('project_context_destination').replace('{agent}', this.agent(tab).name).replace('{provider}', provider?.name || tab.provider || '');
        renderContextAttachments(view.contextAttachments, selections, destination, contextValid, pending || working,
            item => { this.selectedContext.set(tab.id, selections.filter(value => value !== item)); this.renderComposer(pane); });

        view.modelPicker.update(this.modelPickerState(tab, teamPrompt));
        view.draft.placeholder = mode.mode === 'team' ? translate('runtime_chat_describe_a_team_task')
            : translate('runtime_chat_ask_anything');
        const sendLabel = mode.mode === 'team' ? translate('runtime_chat_request_team_plan') : translate('runtime_chat_send_request');
        view.send.title = sendLabel + ' (' + shortcutLabel('sendMessage') + ')';
        view.send.setAttribute('aria-label', sendLabel);
        const canSend = contextValid && (!teamPrompt || mode.eligible) && !this.lead.planning(id) && !session?.teamManaged && this.initialized && this.eventsConnected && !pending && !picking && !working
            && !!this.agent(tab).id && !this.loading.has(id) && available;
        this.draftCanSend.set(view, canSend);
        const enabled = canSend && !!this.workspace.draft(tab).trim();

        let status = translate('runtime_chat_ready');
        if (!this.initialized) status = translate('runtime_chat_connecting_to_runtime');
        else if (!this.eventsConnected) status = translate('runtime_chat_unable_to_receive_runtime_events');
        else if (pending || picking) status = translate('runtime_chat_getting_ready');
        else if (!this.agent(tab).id) status = translate('runtime_chat_create_or_select_an_ai_agent');
        else if (remoteBlocked) status = translate('runtime_chat_remote_resume_blocked_start_a_new_chat');
        else if (!available) status = tab.hostId ? translate('runtime_chat_discover_the_remote_cli_to_continue') : translate('runtime_chat_cli_unavailable');
        else if (this.lead.planning(id)) status = mode.mode === 'auto'
            ? translate('lead_chat_answering_or_coordinating') : translate('runtime_chat_preparing_team_assignments');
        else if (working) status = statusLabel(session!.status);
        else if (desk === 'returning') status = this.agent(tab).name + translate('runtime_chat_is_returning_to_the_desk');
        else if (desk === 'unconfirmed') status = translate('runtime_chat_agent_return_not_confirmed_call_again');
        else if (desk === 'away') status = translate('runtime_chat_agent_is_away_type_to_call_back');
        else if (desk === 'inactive') status = translate('runtime_chat_select_a_chat_to_call_the_agent');
        else if (session) status = statusLabel(session.status);

        updateComposer(view, {
            session, provider, pending, working, enabled, picking, refreshing: this.checkingProviders,
            cancelling: this.cancelPending.has(id) || !!queued?.dispatching, queued: !!queued,
            canCallAgent: !session?.teamManaged && !!this.agent(tab).id && available && !working && !queued && (desk === 'away' || desk === 'inactive' || desk === 'unconfirmed'), status, installedAny: this.providers.some(providerAvailable),
        });

        this.remote.render(view, tab, session, pending || working || picking);
        if (!this.initialized || tab.hostId) view.availability.hidden = true;
        this.updateForkControls(pane);
    }

    private forkContext(tab: ChatTab): ForkContext {
        const session = this.session(tab);
        const id = session?.id || '';
        const planTranscript = this.lead.isPlanTranscript(id, session?.teamManaged);

        return {
            session,
            messages: planTranscript ? EMPTY_CONVERSATION : this.messages.get(id) || EMPTY_CONVERSATION,
            supported: !tab.hostId && typeof this.binding.ForkSession === 'function',
            busy: this.loading.has(id) || this.forking.has(id) || this.pendingSends.has(id)
                || this.queuedPrompts.has(tab.id) || this.picking.has(tab.id) || this.lead.planning(id)
                || this.modelSelectionPending.has(tab.id),
            unfinishedTeam: this.lead.hasUnfinishedRun(id),
        };
    }

    private updateForkControls(pane: ChatPane): void {
        const view = this.views.get(pane.id);
        if (!view) return;

        const context = this.forkContext(this.workspace.active(pane));
        const transcript = view.transcript.firstElementChild;
        const previous = this.forkRenderState.get(view);
        if (previous && previous.transcript === transcript && sameForkContext(previous.context, context)) return;

        this.forkRenderState.set(view, { context, transcript });
        renderForkControls(view.conversationMenu, view.transcript, forkAvailability(context));
    }

    private async copyTranscript(pane: ChatPane): Promise<void> {
        const tab = this.workspace.active(pane);
        const context = this.forkContext(tab);
        if (!forkAvailability(context).canCopy) return;

        const text = copyConversation(context.messages, this.agent(tab).name);
        this.hooks.toast(await copyText(text) ? forkLabels.copied : forkLabels.copyFailed);
    }

    private confirmFork(pane: ChatPane, boundary?: string): void {
        const tab = this.workspace.active(pane);
        const context = this.forkContext(tab);
        try {
            const preview = forkPreview(context, boundary);
            showForkDialog(preview, () => this.forkChat(pane, tab, preview));
        } catch (error) {
            this.hooks.toast(errorText(error));
        }
    }

    private async forkChat(pane: ChatPane, tab: ChatTab, preview: ForkPreview): Promise<void> {
        revalidateFork(this.forkContext(tab), preview);
        const { input } = preview;
        if (!this.binding.ForkSession) throw new Error(forkLabels.unsupported);

        this.forking.add(input.sessionId);
        this.renderComposer(pane);
        try {
            const session = await this.binding.ForkSession(input);
            this.sessions.set(session.id, session);
            const target = this.workspace.pane(pane.id) || this.workspace.focused();
            const destination = this.workspace.openSession(session, target);
            this.renderChat();
            this.activatePane(destination);
            this.hooks.toast(forkLabels.created);
        } finally {
            this.forking.delete(input.sessionId);
            this.renderComposer(pane);
        }
    }

    private renderIfVisible(sessionID: string): void {
        const pane = this.workspace.visibleSession(sessionID);
        if (!pane) return;

        this.renderTranscript(pane);
        this.renderComposer(pane);
    }

    async openPersistedSession(sessionId: string, projectId?: string, messageId?: string): Promise<void> {
        try {
            await this.refreshSessions();
            const session = this.sessions.get(sessionId);
            if (!session || (projectId && (session.projectId !== projectId || session.teamManaged || session.hostId || session.personal))) {
                this.hooks.toast(translate('runtime_chat_conversation_not_found'));
                return;
            }

            const pane = this.workspace.openSession(session);
            this.renderChat();
            this.activatePane(pane, messageId);
        } catch (error) {
            this.hooks.toast(errorText(error));
        }
    }

    selectAgent(agentId: AgentID, fromOffice = false): void {
        const workspaceProjects = new Map(this.workspaces.map(workspace => [workspace.id, workspace.projectId]));
        const activeWorkspaceID = this.workspace.active()?.workspaceId;
        const projectWorkspace = fromOffice && workspaceProjects.get(activeWorkspaceID || '') ? activeWorkspaceID : undefined;
        for (const pane of this.workspace.panes) {
            const tab = pane.tabs.find(item => item.agentId === agentId && !item.sessionID && !item.placeholder
                && (projectWorkspace ? item.workspaceId === projectWorkspace : !workspaceProjects.get(item.workspaceId || '')));
            if (!tab) continue;

            this.workspace.activate(pane, tab.id);
            this.activatePane(pane);
            return;
        }

        const session = this.allSessions().find(item => item.agentId === agentId && (projectWorkspace
            ? !item.teamManaged && item.workspaceId === projectWorkspace
            : isPersonalConversation(item, workspaceProjects.get(item.workspaceId || ''))));
        if (session) {
            const pane = this.workspace.openSession(session);
            this.renderChat();
            this.activatePane(pane);
            return;
        }

        const workspace = this.workspaces.find(item => item.id === projectWorkspace);
        if (workspace) {
            this.openProjectChat(agentId, workspace);
            return;
        }

        this.openNewSession(agentId);
    }

    private openProjectChat(agentId: AgentID, workspace: StoredWorkspace, review = false): void {
        const pane = this.workspace.openNew(agentId);
        const tab = this.workspace.active(pane);
        tab.workspaceId = workspace.id;
        tab.workingDir = workspace.path;
        if (review) this.lead.setMode(this.leadContext(tab), 'team');

        this.workspace.save();
        this.renderChat();
        this.activatePane(pane);
        this.views.get(pane.id)?.draft.focus();
    }

    openNewSession(agentId: AgentID = this.workspace.active()?.agentId || this.agents[0]?.id || '', pane = this.workspace.focused()): void {
        if (!this.agents.some(agent => agent.id === agentId)) {
            window.dispatchEvent(new CustomEvent('clawen:manage-agents'));
            return;
        }

        const active = pane ? this.workspace.active(pane) : undefined;
        if (pane && active && !active.sessionID && !active.hostId && !this.workspace.draft(active) && !active.workingDir) {
            if (active.agentId !== agentId) {
                active.provider = '';
                active.model = '';
                active.effort = '';
            }
            active.agentId = agentId;
            this.workspace.markOpen(active);
            this.workspace.save();
        } else {
            pane = this.workspace.openNew(agentId, pane);
            this.renderChat();
        }

        this.activatePane(pane);
        this.views.get(pane.id)?.draft.focus();
    }

    showProviders(): void {
        window.dispatchEvent(new CustomEvent('clawen:open-settings', { detail: { section: 'providers' } }));
    }

    syncOffice(): void {
        const runningSessions = this.allSessions().filter(session => session.status === 'running');
        const running = new Set(runningSessions.map(session => session.agentId));
        const activities = new Map<AgentID, OfficeWork>();

        for (const session of runningSessions) {
            if (activities.has(session.agentId)) continue;
            const tool = this.toolActivity.active(session.id);
            if (!tool) continue;

            const display = officeToolDisplay(tool.action, tool.category);
            activities.set(session.agentId, { screenKey: display.screen, activityLabel: display.label });
        }

        const roster = officeRoster(this.agents, this.workspace.openAgentCounts(), running, activities);

        this.hooks.syncOffice(roster);
        this.syncDesk();
    }

    private async chooseWorkspace(pane: ChatPane): Promise<void> {
        try {
            const registered = await this.binding.ListWorkspaces('');
            if (registered?.length) {
                this.workspace.focus(pane);
                window.dispatchEvent(new CustomEvent('clawen:choose-workspace'));
                return;
            }

            await this.pickWorkspace(pane);
        } catch (error) {
            this.hooks.toast(errorText(error));
        }
    }

    private async pickWorkspace(pane: ChatPane): Promise<void> {
        const tab = this.workspace.active(pane);
        if (tab.hostId || tab.sessionID || this.picking.has(tab.id)) return;

        this.picking.add(tab.id);
        this.renderComposer(pane);

        try {
            const path = await this.binding.PickWorkspace();
            if (path) {
                tab.workingDir = path;
                tab.workspaceId = undefined;
                this.workspace.markOpen(tab);
                this.syncOffice();
            }
            this.workspace.save();
        } catch (error) {
            this.hooks.toast(errorText(error));
        } finally {
            this.picking.delete(tab.id);

            if (this.workspace.active(pane) === tab) {
                this.renderContext(pane);
                this.renderComposer(pane);
            }
        }
    }

    private async retryTurn(pane: ChatPane, turnId: string): Promise<void> {
        const tab = this.workspace.active(pane);
        const session = this.session(tab);
        const message = session && this.messages.get(session.id)?.find(item => item.turnId === turnId && item.role === 'user');
        if (message) await this.send(pane, message.content);
    }

    private firstQueued(): QueuedPrompt | undefined {
        return this.queuedPrompts.values().next().value;
    }

    private advanceQueue(): void {
        this.syncDesk();
        const next = this.firstQueued();
        if (next && !next.dispatching) this.desk.touch(next.tab.agentId);
        void this.dispatchQueued();
    }

    private removeQueued(queued: QueuedPrompt): void {
        this.queuedPrompts.delete(queued.tab.id);
        if (this.workspace.active(queued.pane) === queued.tab) this.renderPane(queued.pane);

        this.advanceQueue();
    }

    private async dispatchQueued(): Promise<void> {
        const queued = this.firstQueued();
        if (!queued || queued.dispatching || this.desk.state(queued.tab.agentId) !== 'ready') return;

        queued.dispatching = true;
        this.refreshComposers();

        try {
            await this.submitPrompt(queued);
        } finally {
            if (this.queuedPrompts.get(queued.tab.id) === queued) this.removeQueued(queued);
            else this.advanceQueue();
        }
    }

    async send(pane = this.workspace.focused(), retryPrompt?: string): Promise<void> {
        if (!pane) return;

        const tab = this.workspace.active(pane);
        const prompt = (retryPrompt ?? this.workspace.draft(tab)).trim();
        if (!this.initialized || !this.eventsConnected || !this.agent(tab).id || !prompt || !providerAvailable(this.provider(tab))) return;
        if (this.queuedPrompts.has(tab.id) || this.creating.has(tab.id) || this.picking.has(tab.id) || this.modelSelectionPending.has(tab.id)) return;

        const session = this.session(tab);
        if (session && (session.remoteResumeBlocked || (session.hostId && session.status === 'interrupted') || session.teamManaged || session.status === 'running' || this.pendingSends.has(session.id) || this.loading.has(session.id) || this.forking.has(session.id))) return;

        this.focusPane(pane);
        this.workspace.markOpen(tab);
        const mode = this.lead.mode(this.leadContext(tab));
        const teamPlan = retryPrompt === undefined && mode.mode !== 'direct';
        const selected = this.selectedContext.get(tab.id) || [];
        if (selected.length && retryPrompt !== undefined) { this.hooks.toast(translate('project_context_retry_blocked')); return; }
        if (selected.length && (!this.binding.SendWithContext || mode.mode !== 'direct' || selected.some(item => item.projectId !== this.localProject(tab)))) {
            this.hooks.toast(translate('project_context_direct_required')); return;
        }

        if (this.lead.planning(session?.id || '') || (teamPlan && !mode.eligible)) return;
        this.workspace.flushDrafts();
        const queued: QueuedPrompt = { pane, tab, prompt, retry: retryPrompt !== undefined, dispatching: false, teamPlan, autoDispatchReadOnly: teamPlan && mode.mode === 'auto',
            contextRefs: selected.length ? selected.map(item => ({...item.ref})) : undefined, contextProjectId: selected[0]?.projectId };
        this.queuedPrompts.set(tab.id, queued);
        this.renderPane(pane);
        this.renderCurrentRoster();
        this.syncOffice();
        this.advanceQueue();
    }

    private async submitPrompt(queued: QueuedPrompt): Promise<void> {
        const { pane, tab, prompt, retry } = queued;
        if (!this.agent(tab).id || !providerAvailable(this.provider(tab))) {
            this.hooks.toast(translate('runtime_chat_agent_or_cli_unavailable_your_message_remains'));
            return;
        }

        let session = this.session(tab);
        if (!session) {
            if (this.creating.has(tab.id) || this.picking.has(tab.id)) return;

            session = await this.createForPrompt(pane, tab, prompt);
            if (!session) return;
        }

        if (session.remoteResumeBlocked || (session.hostId && session.status === 'interrupted') || session.teamManaged || session.status === 'running' || this.pendingSends.has(session.id) || this.loading.has(session.id) || this.forking.has(session.id)) return;

        if (queued.contextRefs?.length && (queued.teamPlan || !this.binding.SendWithContext || session.projectId !== queued.contextProjectId || session.hostId || session.teamManaged || session.personal)) {
            this.hooks.toast(translate('project_context_direct_required')); return;
        }
        if (queued.teamPlan) {
            try {
                await this.lead.request(this.leadContext(tab), prompt, queued.autoDispatchReadOnly);
                this.workspace.setDraft(tab, '');
                this.workspace.flushDrafts();
            } catch (failure) {
                this.hooks.toast(errorText(failure));
            }
            return;
        }

        const pending: PendingSend = { events: [] };
        this.pendingSends.set(session.id, pending);
        this.draftingTurns.delete(session.id);
        this.errors.delete(session.id);
        this.renderIfVisible(session.id);

        try {
            const turn = queued.contextRefs?.length
                ? await this.binding.SendWithContext!(session.id, prompt, queued.contextRefs)
                : await this.binding.Send(session.id, prompt);
            if (queued.contextRefs?.length) this.selectedContext.delete(tab.id);
            if (!retry) {
                this.workspace.setDraft(tab, '');
                this.workspace.flushDrafts();
            }
            const visible = this.workspace.visibleSession(session.id);
            const view = visible && this.views.get(visible.id);
            if (view && !retry) view.draft.value = '';
            this.queuedPrompts.delete(tab.id);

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
            this.draftingTurns.delete(session.id);
            this.errors.set(session.id, errorText(failure));
            this.hooks.toast(errorText(failure));
            void this.refreshSessionsSafely();
        } finally {
            this.pendingSends.delete(session.id);
            this.renderIfVisible(session.id);
            this.renderAllTabs();
            this.renderCurrentRoster();
            this.syncOffice();
        }
    }

    private async createForPrompt(pane: ChatPane, tab: ChatTab, prompt: string): Promise<ChatSession | undefined> {
        this.creating.add(tab.id);
        this.renderComposer(pane);

        try {
            const title = conversationTitle(prompt) || translate('runtime_chat_new_chat');
            const input = {
                agentId: tab.agentId, provider: tab.provider, workingDir: tab.workingDir, workspaceId: tab.workspaceId, title,
                model: tab.model || '', effort: tab.effort || '',
            };
            let session: ChatSession;
            if (tab.hostId) {
                if (!this.binding.CreateRemoteSession || !providerAvailable(this.provider(tab))) throw new Error(translate('runtime_chat_discover_the_selected_host_cli_first'));
                session = await this.binding.CreateRemoteSession({ ...input, workingDir: '', workspaceId: '', model: '', effort: '' }, tab.hostId);
                if (session.hostId !== tab.hostId) throw new Error(translate('runtime_chat_remote_session_host_mismatch_nothing_was_sent'));
            } else {
                session = await this.binding.CreateSession(input);
            }

            this.sessionRequest++;
            this.sessions.set(session.id, session);
            this.messages.set(session.id, []);
            this.workspace.attachSession(tab, session);
            if (this.workspace.active(pane) === tab) this.renderPane(pane);
            this.renderCurrentRoster();

            return session;
        } catch (error) {
            this.hooks.toast(errorText(error));
            return undefined;
        } finally {
            this.creating.delete(tab.id);
            this.renderComposer(pane);
        }
    }

    private async cancel(pane: ChatPane): Promise<void> {
        const tab = this.workspace.active(pane);
        const queued = this.queuedPrompts.get(tab.id);
        if (queued) {
            if (!queued.dispatching) this.removeQueued(queued);
            return;
        }

        const session = this.session(tab);
        if (session?.status !== 'running' || session.teamManaged || this.cancelPending.has(session.id)) return;

        this.cancelPending.add(session.id);
        this.renderComposer(pane);

        try {
            await this.binding.Cancel(session.id);
        } catch (failure) {
            this.hooks.toast(errorText(failure));
        } finally {
            this.cancelPending.delete(session.id);
            this.renderComposer(pane);
        }
    }

    private modelPickerState(tab: ChatTab, teamPrompt = false): PickerState {
        const session = this.session(tab);
        const id = session?.id ?? '';
        const pending = this.queuedPrompts.has(tab.id) || this.creating.has(tab.id)
            || this.picking.has(tab.id) || this.modelSelectionPending.has(tab.id);
        const running = session?.status === 'running' || this.pendingSends.has(id)
            || this.loading.has(id) || this.lead.planning(id) || this.forking.has(id);

        return {
            tabId: tab.id,
            provider: this.provider(tab),
            capabilities: tab.hostId ? undefined : this.modelCatalogs.get(tab.provider),
            ...selectedModelOptions(tab, session),
            loading: !this.initialized || this.checkingProviders,
            unavailable: this.catalogFailures.has(tab.provider),
            locked: !!session?.providerSessionId || (!!session && !this.binding.SetSessionModelOptions),
            busy: pending || running,
            teamManaged: !!session?.teamManaged || teamPrompt,
            supported: !tab.hostId && !!this.binding.ListProviderModelCapabilities,
        };
    }

    private async selectModelOptions(pane: ChatPane, model: string, effort: string): Promise<void> {
        const tab = this.workspace.active(pane);
        const session = this.session(tab);
        const mode = this.lead.mode(this.leadContext(tab));
        const state = this.modelPickerState(tab, mode.visible && mode.mode !== 'direct');

        if (!allowsSelection(state, model, effort)) return;
        if (state.model === model && state.effort === effort) return;

        if (!session) {
            tab.model = model;
            tab.effort = effort;
            this.workspace.save();
            this.renderComposer(pane);
            return;
        }

        if (!this.binding.SetSessionModelOptions) return;
        this.modelSelectionPending.add(tab.id);
        this.renderComposer(pane);

        try {
            const updated = await this.binding.SetSessionModelOptions(session.id, model, effort);
            this.sessionRequest++;
            this.sessions.set(session.id, updated);
            tab.model = updated.model;
            tab.effort = updated.effort;
            this.workspace.save();
        } catch (error) {
            this.hooks.toast(errorText(error));
        } finally {
            this.modelSelectionPending.delete(tab.id);
            this.renderComposer(pane);
        }
    }

    private async refreshProviders(): Promise<void> {
        this.providers = await this.binding.ListProviders() || [];
        const catalogs = new Map<string, ModelCapabilities>();
        const failures = new Set<string>();
        const listCapabilities = this.binding.ListProviderModelCapabilities?.bind(this.binding);
        if (listCapabilities) {
            await Promise.all(this.providers.filter(providerAvailable).map(async provider => {
                try {
                    const catalog = await listCapabilities(provider.id);
                    if (catalog.provider === provider.id && Array.isArray(catalog.models)) {
                        catalogs.set(provider.id, catalog);
                        return;
                    }

                    failures.add(provider.id);
                } catch {
                    failures.add(provider.id);
                }
            }));
        }
        this.modelCatalogs = catalogs;
        this.catalogFailures = failures;

        for (const pane of this.workspace.panes) {
            this.renderContext(pane);
            this.renderComposer(pane);
        }

        this.renderCurrentRoster();
    }

    private async checkProviders(): Promise<void> {
        if (this.checkingProviders) return;

        this.checkingProviders = true;
        for (const pane of this.workspace.panes) this.renderComposer(pane);

        try {
            await this.refreshProviders();
        } catch (error) {
            this.hooks.toast(errorText(error));
        } finally {
            this.checkingProviders = false;
            for (const pane of this.workspace.panes) this.renderComposer(pane);
        }
    }

    private async refreshSessions(): Promise<void> {
        const request = ++this.sessionRequest;
        const revision = this.statusRevision;
        const sessions = await this.binding.ListSessions('') || [];
        if (request !== this.sessionRequest) return;

        this.sessions = new Map(sessions.map(session => {
            const event = this.sessionStatuses.get(session.id);
            const preserve = event && (event.revision > revision || (event.volatile && session.status === 'running'));

            return [session.id, preserve ? { ...session, status: event.status } : session];
        }));

        this.renderAllTabs();
        this.renderCurrentRoster();
        this.syncOffice();

        for (const pane of this.workspace.panes) this.renderComposer(pane);
    }

    private async refreshSessionsSafely(): Promise<void> {
        try {
            await this.refreshSessions();
        } catch (error) {
            this.hooks.toast(errorText(error));
        }
    }

    private async loadActiveHistories(): Promise<void> {
        await Promise.all(this.workspace.panes.map(pane => this.loadPaneHistory(pane)));
    }

    private async loadPaneHistory(pane: ChatPane): Promise<void> {
        const session = this.session(this.workspace.active(pane));
        if (!session || this.loading.has(session.id)) return;

        // Cached terminal history is authoritative until a real run changes it.
        if (!this.messages.has(session.id) || session.status === 'running') await this.loadHistory(session.id);
    }

    private async loadHistory(sessionID: string): Promise<void> {
        // Local turns append persisted serial deltas; a concurrent snapshot could double text.
        if (this.localTurns.has(sessionID)) return;

        const request = (this.historyRequests.get(sessionID) || 0) + 1;
        this.historyRequests.set(sessionID, request);
        this.loading.add(sessionID);
        this.renderIfVisible(sessionID);

        try {
            const [messages, tools] = await Promise.all([
                this.binding.ListMessages(sessionID),
                this.binding.ListToolActivity?.(sessionID).catch(() => []) ?? Promise.resolve([]),
            ]);
            if (this.historyRequests.get(sessionID) !== request) return;

            this.toolActivity.hydrate(tools || []);
            this.syncOffice();
            this.messages.set(sessionID, (messages || []).sort((left, right) => left.sequence - right.sequence));
            if (!this.sessionStatuses.get(sessionID)?.volatile) this.errors.delete(sessionID);
        } catch (failure) {
            if (this.historyRequests.get(sessionID) === request) this.errors.set(sessionID, errorText(failure));
        } finally {
            if (this.historyRequests.get(sessionID) === request) {
                this.loading.delete(sessionID);
                this.renderIfVisible(sessionID);
            }
        }
    }

    private mergeMessages(sessionID: string, messages: ChatMessage[]): void {
        const existing = new Map((this.messages.get(sessionID) || []).map(message => [message.id, message]));

        for (const message of messages) existing.set(message.id, { ...message });

        this.messages.set(sessionID, [...existing.values()].sort((left, right) => left.sequence - right.sequence));
    }

    private setStatus(sessionID: string, status: RunStatus, volatile = false): void {
        const session = this.sessions.get(sessionID);
        this.sessionStatuses.set(sessionID, { status, revision: ++this.statusRevision, volatile });

        if (session) this.sessions.set(sessionID, { ...session, status,
            remoteResumeBlocked: session.remoteResumeBlocked || (!!session.hostId && status === 'interrupted') });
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
            if (this.workspace.visibleSession(sessionID)) void this.loadHistory(sessionID);
        }, 160);

        this.historyTimers.set(sessionID, timer);
    }

    private queueVisibleUpdate(sessionID: string): VisibleUpdate {
        const pending = this.visibleUpdates.get(sessionID);
        if (pending) return pending;

        const update: VisibleUpdate = {
            timer: window.setTimeout(() => this.flushVisibleUpdate(sessionID), STREAM_RENDER_DELAY_MS),
            toolTurns: new Set<string>(),
        };
        this.visibleUpdates.set(sessionID, update);

        return update;
    }

    private queueVisibleMessage(sessionID: string, message: ChatMessage): void {
        this.queueVisibleUpdate(sessionID).message = message;
    }

    private queueVisibleTools(sessionID: string, turnId: string): void {
        this.queueVisibleUpdate(sessionID).toolTurns.add(turnId);
    }

    private flushVisibleUpdate(sessionID: string): void {
        const queued = this.visibleUpdates.get(sessionID);
        if (!queued) return;

        this.visibleUpdates.delete(sessionID);
        if (queued.toolTurns.size) this.syncOffice();

        const pane = this.workspace.visibleSession(sessionID);
        const view = pane && this.views.get(pane.id);
        if (!pane || !view) return;

        const managed = this.session(this.workspace.active(pane))?.teamManaged;
        if (this.lead.isPlanTranscript(sessionID, managed)) return;

        const history = this.messages.get(sessionID) || [];
        const drafting = this.draftingTurns.get(sessionID);
        if (queued.message && this.localTurns.get(sessionID) === queued.message.turnId
            && !updateVisibleMessage(view.transcript, queued.message, drafting === queued.message.turnId)) {
            this.renderTranscript(pane);
            return;
        }

        for (const turnId of queued.toolTurns) {
            const message = history.find(message => message.turnId === turnId && message.role === 'assistant');
            // The Send acknowledgement may not have attached this turn yet.
            // When it does, its ordinary transcript render includes accepted tools.
            if (!message) continue;

            if (!updateVisibleTools(view.transcript, turnId, this.toolActivity.forTurn(sessionID, turnId), message, drafting === turnId)) {
                this.renderTranscript(pane);
                break;
            }
        }
    }

    private cancelVisibleUpdate(sessionID: string): void {
        const queued = this.visibleUpdates.get(sessionID);
        if (!queued) return;

        window.clearTimeout(queued.timer);
        this.visibleUpdates.delete(sessionID);
        if (queued.toolTurns.size) this.syncOffice();
    }

    private onRunEvent(event: RunEvent): void {
        if (!event || !this.agents.some(agent => agent.id === event.agentId) || !event.sessionId || !event.turnId) return;

        const pending = this.pendingSends.get(event.sessionId);
        if (pending) pending.events.push(event);
        if (event.status) this.setStatus(event.sessionId, event.status, event.kind === 'error');
        if (event.error) this.errors.set(event.sessionId, event.error);

        if (event.kind === 'tool') {
            if (this.toolActivity.accept(event)) {
                if (this.draftingTurns.get(event.sessionId) === event.turnId) this.draftingTurns.delete(event.sessionId);
                this.queueVisibleTools(event.sessionId, event.turnId);
            }

            return;
        }

        if (event.kind === 'delta') {
            if (event.delta) this.draftingTurns.set(event.sessionId, event.turnId);
            if (pending) return;

            const visible = this.workspace.visibleSession(event.sessionId);
            if (this.localTurns.get(event.sessionId) === event.turnId) {
                const message = this.applyDelta(event);
                if (visible && message) this.queueVisibleMessage(event.sessionId, message);
            } else if (visible) {
                this.scheduleHistory(event.sessionId);
            }

            return;
        }

        if (isTerminal(event.status)) {
            if (this.draftingTurns.get(event.sessionId) === event.turnId) this.draftingTurns.delete(event.sessionId);
            this.toolActivity.finish(event.sessionId, event.turnId, event.status!);
            this.cancelVisibleUpdate(event.sessionId);
            this.localTurns.delete(event.sessionId);
            window.clearTimeout(this.historyTimers.get(event.sessionId));
            this.historyTimers.delete(event.sessionId);
            void this.loadHistory(event.sessionId);
            void this.refreshSessionsSafely();
        }

        this.renderIfVisible(event.sessionId);

        if (event.status) {
            this.renderAllTabs();
            this.renderCurrentRoster();
            this.syncOffice();
        }
    }
}
