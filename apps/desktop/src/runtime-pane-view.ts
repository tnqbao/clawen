import { translate } from './i18n.js';
import { shortcutLabel } from './shortcuts.js';
import { ModelPicker } from './runtime-model-picker.js';

import { createConversationMenu, type ConversationMenu } from './chat-fork-view.js';
import { providerMark } from './provider-mark.js';
import { permissionDescription, permissionLimit } from './roster-client.js';
import { providerAvailable, type AgentIdentity, type ChatSession, type Provider } from './runtime-client.js';
import { EMPTY_AGENT } from './runtime-roster.js';
import { MAX_PANES, type ChatPane, type ChatTab } from './runtime-workspace.js';
import { actionButton, avatar, create, projectName, statusDot, statusLabel } from './runtime-chat-view.js';

export interface PaneView {
    root: HTMLElement;
    modelPicker: ModelPicker;
    tabs: HTMLElement;
    conversationMenu: ConversationMenu;
    heading: HTMLElement;
    context: HTMLElement;
    transcript: HTMLElement;
    draft: HTMLTextAreaElement;
    contextAttachments: HTMLElement;
    leadMode: HTMLElement;
    hostRow: HTMLElement;
    hostSelect: HTMLSelectElement;
    hostProbe: HTMLButtonElement;
    hostNotice: HTMLElement;
    setup: HTMLElement;
    agentChoice: HTMLElement;
    agentOptions: HTMLElement;
    providerChoice: HTMLElement;
    providerOptions: HTMLElement;
    workspaceButton: HTMLButtonElement;
    workspaceLabel: HTMLElement;
    availability: HTMLElement;
    availabilityTitle: HTMLElement;
    availabilityHint: HTMLElement;
    refresh: HTMLButtonElement;
    status: HTMLElement;
    footer: HTMLElement;
    send: HTMLButtonElement;
    cancel: HTMLButtonElement;
    closePane: HTMLButtonElement;
    addPane: HTMLButtonElement;
    switchPane: HTMLButtonElement;
    dispose(): void;
}

interface PaneContext {
    tab: ChatTab;
    session?: ChatSession;
    agent: AgentIdentity;
    agents: AgentIdentity[];
    providers: Provider[];
    modelPickerSupported?: boolean;
    remoteHostName?: string;
}

interface ComposerState {
    session?: ChatSession;
    provider?: Provider;
    pending: boolean;
    working: boolean;
    enabled: boolean;
    picking: boolean;
    refreshing: boolean;
    cancelling: boolean;
    queued: boolean;
    canCallAgent: boolean;
    status: string;
    installedAny: boolean;
}

function find<T extends HTMLElement>(root: HTMLElement, role: string): T {
    return root.querySelector<T>('[data-part="' + role + '"]')!;
}

export function createPaneView(pane: ChatPane): PaneView {
    const root = create('section', 'chat-pane');
    root.dataset.pane = pane.id;
    root.setAttribute('aria-label', translate('runtime_pane_view_chat_pane'));
    root.innerHTML = `
        <div class="pane-tabbar">
            <div data-part="tabs" class="pane-tabs" role="tablist" aria-label="${translate('runtime_pane_view_open_sessions')}"></div>
            <div class="pane-actions" role="group" aria-label="${translate('runtime_pane_view_chat_controls')}">
                <button type="button" data-action="next-pane" data-part="switch-pane" class="pane-icon pane-switch" title="${translate('runtime_pane_view_switch_chat_pane')}" aria-label="${translate('runtime_pane_view_switch_chat_pane')}">${translate('runtime_pane_view_pane')}</button>
                <button type="button" data-action="new-tab" class="pane-icon" title="${translate('runtime_pane_view_new_chat')}" aria-label="${translate('runtime_pane_view_new_chat')}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg></button>
                <details class="pane-layout-menu">
                    <summary class="pane-icon" title="${translate('runtime_pane_view_chat_layout')}" aria-label="${translate('runtime_pane_view_chat_layout')}"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M10 4v12"/></svg></summary>
                    <div class="pane-layout-options">
                        <button type="button" data-action="split-horizontal" class="pane-layout-option"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M10 4v12"/></svg><span>${translate('runtime_pane_view_split_side_by_side')}</span></button>
                        <button type="button" data-action="split-vertical" class="pane-layout-option"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M3 10h14"/></svg><span>${translate('runtime_pane_view_split_top_and_bottom')}</span></button>
                        <button type="button" data-action="add-pane" data-part="add-pane" class="pane-layout-option"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M9 4v12m1-6h7M13.5 5.5v3m-1.5-1.5h3"/></svg><span>${translate('runtime_pane_view_add_third_pane')}</span></button>
                        <button type="button" data-action="close-pane" data-part="close-pane" class="pane-layout-option"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg><span>${translate('runtime_pane_view_close_pane')}</span></button>
                    </div>
                </details>
            </div>
        </div>
        <header class="pane-heading">
            <div data-part="heading" class="pane-title"></div>
            <div data-part="context" class="pane-context"></div>
        </header>
        <article data-part="transcript" class="pane-transcript" aria-label="${translate('runtime_pane_view_conversation_history')}"></article>
        <footer class="pane-bottom">
            <div data-part="status" class="pane-status" role="status"></div>
            <div class="pane-composer">
                <div data-part="availability" class="pane-availability" hidden>
                    <div class="availability-copy"><strong data-part="availability-title"></strong><span data-part="availability-hint"></span></div>
                    <button type="button" data-action="provider-settings" class="pane-secondary">${translate('runtime_pane_view_cli_settings')}</button>
                    <button type="button" data-action="refresh-provider" data-part="refresh" class="pane-secondary">${translate('runtime_pane_view_check_again')}</button>
                </div>
                <div data-part="context-attachments" class="context-attachments" hidden></div>
                <textarea data-part="draft" class="pane-draft" aria-label="${translate('runtime_pane_view_enter_request')}" placeholder="${translate('runtime_pane_view_ask_anything')}"></textarea>
                <div class="pane-composer-controls">
                    <div data-part="setup" class="pane-setup">
                        <details class="pane-menu"><summary data-part="agent-choice" aria-label="${translate('runtime_pane_view_select_agent')}"></summary><div data-part="agent-options" class="pane-options"></div></details>
                        <details class="pane-menu"><summary data-part="provider-choice" aria-label="${translate('runtime_pane_view_select_cli')}"></summary><div data-part="provider-options" class="pane-options"></div></details>
                        <button type="button" data-action="pick-workspace" data-part="workspace-button" class="pane-workspace-button" aria-label="${translate('runtime_pane_view_choose_working_directory')}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5h5l2 2h8v9H2.5Z"/></svg><span data-part="workspace-label">${translate('runtime_pane_view_select_folder')}</span><svg class="control-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg></button>
                    </div>
                    <div class="pane-composer-options">
                        <div data-part="host-row" class="pane-host-row" hidden>
                            <label class="pane-host-select-label"><svg class="host-icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="10" rx="1.5"/><path d="M7 17h6m-3-3v3"/></svg><select data-part="host-select" aria-label="${translate('runtime_pane_view_execution_host')}"></select></label>
                            <button type="button" data-part="host-probe" data-action="discover-remote-cli" class="pane-secondary" hidden>${translate('runtime_pane_view_discover_cli')}</button>
                            <span data-part="host-notice" class="pane-host-notice" role="status"></span>
                        </div>
                        <div data-part="lead-mode" class="lead-mode" hidden></div>
                    </div>
                    <div class="pane-send-actions">
                        <button type="button" data-action="cancel" data-part="cancel" class="pane-cancel" aria-label="${translate('runtime_pane_view_stop')}" hidden><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="5" y="5" width="10" height="10" rx="1.7" fill="currentColor" stroke="none"/></svg></button>
                        <button type="button" data-action="send" data-part="send" class="pane-send" aria-label="${translate('runtime_pane_view_send_request')}" title="${translate('runtime_pane_view_send_request_enter')}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 15V5m-4.5 4.5L10 5l4.5 4.5"/></svg></button>
                    </div>
                </div>
            </div>
            <div data-part="footer" class="pane-footer-context"></div>
        </footer>
    `;

    const modelPicker = new ModelPicker();
    root.querySelector('.pane-composer-options')!.before(modelPicker.root);

    const conversationMenu = createConversationMenu();
    root.querySelector('.pane-layout-menu')!.before(conversationMenu.root);

    const draft = find<HTMLTextAreaElement>(root, 'draft');
    const transcript = find(root, 'transcript');
    let gutter = -1;
    const observer = new ResizeObserver(() => {
        fitDraft(draft);
        const measured = Math.max(0, transcript.offsetWidth - transcript.clientWidth);
        if (gutter === measured) return;
        gutter = measured;
        root.style.setProperty('--pane-scroll-gutter', measured + 'px');
    });
    observer.observe(draft);
    observer.observe(transcript);

    return {
        root,
        modelPicker,

        conversationMenu,
        dispose: () => observer.disconnect(),
        tabs: find(root, 'tabs'),
        heading: find(root, 'heading'),
        context: find(root, 'context'),
        transcript,
        draft,
        contextAttachments: find(root, 'context-attachments'),
        leadMode: find(root, 'lead-mode'),
        hostRow: find(root, 'host-row'),
        hostSelect: find(root, 'host-select'),
        hostProbe: find(root, 'host-probe'),
        hostNotice: find(root, 'host-notice'),
        setup: find(root, 'setup'),
        agentChoice: find(root, 'agent-choice'),
        agentOptions: find(root, 'agent-options'),
        providerChoice: find(root, 'provider-choice'),
        providerOptions: find(root, 'provider-options'),
        workspaceButton: find(root, 'workspace-button'),
        workspaceLabel: find(root, 'workspace-label'),
        availability: find(root, 'availability'),
        availabilityTitle: find(root, 'availability-title'),
        availabilityHint: find(root, 'availability-hint'),
        refresh: find(root, 'refresh'),
        status: find(root, 'status'),
        footer: find(root, 'footer'),
        send: find(root, 'send'),
        cancel: find(root, 'cancel'),
        closePane: find(root, 'close-pane'),
        addPane: find(root, 'add-pane'),
        switchPane: find(root, 'switch-pane'),
    };
}

function updateTabClipping(strip: HTMLElement): void {
    const lane = strip.getBoundingClientRect();
    for (const tab of strip.querySelectorAll<HTMLElement>('.pane-tab')) {
        const rect = tab.getBoundingClientRect();
        const visibleWidth = Math.max(0, Math.min(lane.right, rect.right) - Math.max(lane.left, rect.left));
        // A narrow sliver of the preceding tab may contain only its X.
        // Keep its reserved slot but never expose an orphan close button.
        tab.classList.toggle('tab-clipped', !tab.classList.contains('tab-active')
            && visibleWidth < Math.min(80, rect.width / 2));
    }
}

export function renderTabs(
    view: PaneView, pane: ChatPane, focused: boolean, paneCount: number,
    sessions: Map<string, ChatSession>, agents: AgentIdentity[],
): void {
    view.root.classList.toggle('pane-focused', focused);
    view.closePane.hidden = paneCount === 1;
    view.addPane.hidden = paneCount < 2 || paneCount >= MAX_PANES;
    view.switchPane.hidden = paneCount === 1;
    view.switchPane.textContent = paneCount + (paneCount === 1 ? translate('runtime_pane_view_pane_alternative') : translate('runtime_pane_view_panes'));

    const previousActive = view.tabs.dataset.activeTab;
    const previousScroll = view.tabs.scrollLeft;
    const wasFocused = view.tabs.dataset.focused === 'true';
    const reveal = previousActive !== pane.activeTabID || (focused && !wasFocused);
    view.tabs.dataset.activeTab = pane.activeTabID;
    view.tabs.dataset.focused = String(focused);

    // Native chrome keeps free space draggable; only the overflow lane
    // translates a conventional wheel into horizontal tab scrolling.
    if (!view.tabs.dataset.scrollBound) {
        view.tabs.dataset.scrollBound = 'true';
        view.tabs.addEventListener('scroll', () => updateTabClipping(view.tabs), { passive: true });
        view.tabs.addEventListener('wheel', event => {
            if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)
                || view.tabs.scrollWidth <= view.tabs.clientWidth) return;
            const before = view.tabs.scrollLeft;
            view.tabs.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
            if (view.tabs.scrollLeft !== before) event.preventDefault();
        }, { passive: false });
    }

    const entries = pane.tabs.map(tab => {
        const session = tab.sessionID ? sessions.get(tab.sessionID) : undefined;
        const agent = agents.find(item => item.id === tab.agentId) || EMPTY_AGENT;
        const title = session?.title || (agent.id ? agent.name : translate('runtime_pane_view_new_chat'));
        return { tab, session, agent, title };
    });
    const signature = JSON.stringify(entries.map(({ tab, session, agent, title }) => [
        tab.id, tab.id === pane.activeTabID, title, agent.id, agent.avatar, session?.status,
    ]));
    if (view.tabs.dataset.signature !== signature) {
        const activeControl = document.activeElement instanceof HTMLButtonElement && view.tabs.contains(document.activeElement)
            ? { action: document.activeElement.dataset.action, tab: document.activeElement.dataset.tab } : undefined;
        const nodes = entries.map(({ tab, session, agent, title }) => {
            const group = create('div', 'pane-tab');
            const active = tab.id === pane.activeTabID;
            group.classList.toggle('tab-active', active);

            const button = actionButton('activate-tab', '', 'pane-tab-label');
            button.dataset.tab = tab.id;
            button.setAttribute('role', 'tab');
            button.setAttribute('aria-selected', String(active));
            const label = session ? title + ' · ' + statusLabel(session.status) : title;
            button.title = label;
            button.setAttribute('aria-label', label);
            button.append(avatar(agent), create('span', 'pane-tab-title', title));
            if (session) button.append(statusDot(session.status));

            const close = actionButton('close-tab', '', 'pane-tab-close');
            close.dataset.tab = tab.id;
            labelControl(close, translate('runtime_pane_view_close_chat') + title);
            close.title += ' (' + shortcutLabel('closeChat') + ')';
            const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            icon.setAttribute('viewBox', '0 0 16 16');
            icon.setAttribute('aria-hidden', 'true');
            const path = document.createElementNS(icon.namespaceURI, 'path');
            path.setAttribute('d', 'm4.5 4.5 7 7m0-7-7 7');
            icon.append(path);
            close.append(icon);

            group.append(button, close);
            return group;
        });
        view.tabs.replaceChildren(...nodes);
        view.tabs.dataset.signature = signature;
        view.tabs.scrollLeft = previousScroll;
        if (activeControl) {
            [...view.tabs.querySelectorAll<HTMLButtonElement>('button')].find(button =>
                button.dataset.action === activeControl.action && button.dataset.tab === activeControl.tab)?.focus({ preventScroll: true });
        }
    }

    if (reveal && view.tabs.clientWidth) {
        const activeTab = view.tabs.querySelector<HTMLElement>('.tab-active');
        if (activeTab) {
            const strip = view.tabs.getBoundingClientRect();
            const item = activeTab.getBoundingClientRect();
            if (item.left < strip.left) view.tabs.scrollLeft += item.left - strip.left;
            else if (item.right > strip.right) view.tabs.scrollLeft += item.right - strip.right;
        }
    }
    updateTabClipping(view.tabs);
}

function option(action: string, value: string, title: string, detail: string, selected: boolean): HTMLButtonElement {
    const button = actionButton(action, '', 'pane-option');
    button.dataset.value = value;
    button.setAttribute('aria-pressed', String(selected));
    const info = create('span', 'pane-option-info');
    info.append(create('strong', '', title), create('small', '', detail));
    button.append(info, create('span', 'pane-option-check', selected ? '✓' : ''));
    return button;
}

function dropdownChevron(): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(ns, 'svg');
    icon.setAttribute('viewBox', '0 0 20 20');
    icon.setAttribute('aria-hidden', 'true');
    icon.classList.add('control-chevron');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'm5 8 5 5 5-5');
    icon.append(path);
    return icon;
}

function labelControl(control: HTMLElement, label: string): void {
    control.title = label;
    control.setAttribute('aria-label', label);
}

function permissionMenu(providerId: string, personal: boolean, agent: AgentIdentity): HTMLElement {
    const menu = create('details', 'pane-menu pane-permission-menu');
    const summary = create('summary', 'pane-permission', translate('runtime_pane_view_read_only'));
    const shield = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    shield.setAttribute('viewBox', '0 0 20 20');
    shield.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M10 2.5 16 5v4c0 4-2.5 6.5-6 8.5C6.5 15.5 4 13 4 9V5Z');
    shield.append(path);
    summary.prepend(shield);
    summary.append(dropdownChevron());
    labelControl(summary, translate('runtime_pane_view_permissions_read_only'));

    const content = create('div', 'pane-options permission-options');
    const scope = personal
        ? translate('runtime_pane_view_personal_chat_uses_a_private_app_folder')
        : translate('runtime_pane_view_uses_the_selected_working_directory');

    const settings = actionButton('permission-settings', translate('runtime_pane_view_agent_settings'), 'permission-settings-link');
    settings.dataset.permissionAgent = agent.id;

    content.append(
        create('strong', '', translate('runtime_pane_view_read_only_access')),
        create('p', '', permissionDescription(providerId)),
        create('p', '', scope),
        create('p', 'permission-limit', permissionLimit()),
        settings,
    );
    menu.append(summary, content);

    return menu;
}

export function renderPaneContext(view: PaneView, model: PaneContext): void {
    const { tab, session, agent, agents, providers } = model;
    const provider = providers.find(item => item.id === tab.provider);
    view.heading.textContent = session?.title || translate('runtime_pane_view_new_chat');
    const remote = !!tab.hostId;
    const personal = !remote && (!tab.workingDir || !!(session && 'personal' in session && session.personal));
    view.context.textContent = remote ? model.remoteHostName || translate('runtime_pane_view_remote') : personal ? translate('runtime_pane_view_personal') : projectName(tab.workingDir);
    view.context.title = remote ? [model.remoteHostName, tab.workingDir].filter(Boolean).join(' · ') : personal ? translate('runtime_pane_view_personal') : tab.workingDir;
    view.draft.placeholder = agent.id ? translate('runtime_pane_view_message') + agent.name + '…' : translate('runtime_pane_view_create_an_ai_agent_to_get_started');
    view.setup.hidden = !!session;

    const folder = create('span', 'pane-footer-path', remote ? model.remoteHostName || translate('runtime_pane_view_remote') : personal ? translate('runtime_pane_view_personal') : projectName(tab.workingDir));
    if (!personal) folder.title = tab.workingDir;
    const permission = agent.id && (tab.provider === 'codex' || tab.provider === 'claude')
        ? [permissionMenu(tab.provider, personal, agent)] : [];
    const providerLabel = create('span', 'pane-footer-provider');
    if (provider) providerLabel.append(providerMark(provider.id));
    providerLabel.append(create('span', '', provider?.name || tab.provider || translate('runtime_pane_view_no_cli_selected')));
    view.footer.replaceChildren(...(session ? [...(session.teamManaged || !provider || !model.modelPickerSupported ? [providerLabel] : []), folder, ...permission] : permission));

    if (session) return;

    const agentName = agent.name || translate('runtime_pane_view_agent');
    view.agentChoice.replaceChildren(avatar(agent), create('span', '', agentName), dropdownChevron());
    labelControl(view.agentChoice, translate('runtime_pane_view_select_agent') + ': ' + agentName);
    view.agentOptions.replaceChildren(...agents.map(item => {
        const button = option('pick-agent', item.id, item.name, item.role, item.id === agent.id);
        button.prepend(avatar(item));
        return button;
    }));

    view.providerChoice.replaceChildren();
    if (provider) view.providerChoice.append(providerMark(provider.id));
    const providerName = provider?.name || translate('runtime_pane_view_select_cli');
    view.providerChoice.append(create('span', '', providerName), dropdownChevron());
    labelControl(view.providerChoice, translate('runtime_pane_view_select_cli') + ': ' + providerName);
    const items = providers.map(item => {
        const detail = item.enabled === false ? translate('runtime_pane_view_disabled_in_settings') : item.installed ? translate('runtime_pane_view_cli_detected') : translate('runtime_pane_view_cli_not_detected');
        const button = option('pick-provider', item.id, item.name, detail, item.id === tab.provider);
        button.prepend(providerMark(item.id));
        button.disabled = !providerAvailable(item);
        return button;
    });
    view.providerOptions.replaceChildren(...(items.length ? items : [create('p', 'pane-options-empty', translate('runtime_pane_view_no_cli_available'))]));

    view.workspaceButton.hidden = remote;
    view.workspaceLabel.textContent = tab.workingDir ? projectName(tab.workingDir) : translate('runtime_pane_view_personal');
    labelControl(view.workspaceButton, translate('runtime_pane_view_choose_a_project_or_folder') + ': ' + (tab.workingDir || view.workspaceLabel.textContent));
}

const draftMeasurements = new WeakMap<HTMLTextAreaElement, { value: string; width: number }>();

function fitDraft(draft: HTMLTextAreaElement): void {
    const width = draft.clientWidth;
    if (!width) return;

    const previous = draftMeasurements.get(draft);
    if (previous?.width === width && previous.value === draft.value) return;

    draftMeasurements.set(draft, { value: draft.value, width });
    draft.style.height = '0px';
    draft.style.height = draft.scrollHeight + 'px';
}

export function updateComposerDraft(view: PaneView, canSend: boolean): void {
    fitDraft(view.draft);
    view.send.disabled = !canSend || !view.draft.value.trim();
}

export function updateComposer(view: PaneView, state: ComposerState): void {
    fitDraft(view.draft);
    view.root.classList.toggle('team-managed', !!state.session?.teamManaged);
    if (state.session?.teamManaged) {
        view.draft.disabled = true;
        view.send.disabled = true;
        view.send.hidden = true;
        view.cancel.hidden = true;
        view.availability.hidden = true;
        view.root.querySelectorAll<HTMLButtonElement>('[data-action=retry-turn]').forEach(button => { button.disabled = true; });
        view.status.hidden = false;
        view.status.replaceChildren(
            statusDot(state.session.status),
            create('span', '', translate('runtime_pane_view_team_owned_transcript_manage_execution_in_tasks')),
            actionButton('open-team-tasks', translate('runtime_pane_view_tasks'), 'pane-call-agent'),
        );
        view.root.classList.toggle('pane-running', state.working);
        return;
    }

    view.draft.disabled = state.pending || state.picking;
    const stopping = state.working || state.queued;
    const focused = document.activeElement;
    view.send.disabled = !state.enabled;
    view.send.hidden = stopping;
    view.cancel.hidden = !stopping;
    const cancelLabel = state.queued ? translate('runtime_pane_view_cancel_send') : translate('runtime_pane_view_stop');
    const cancelPendingLabel = state.queued ? translate('runtime_pane_view_cancelling_send') : translate('runtime_pane_view_stopping');
    labelControl(view.cancel, state.cancelling ? cancelPendingLabel : cancelLabel);
    view.cancel.disabled = state.cancelling;
    if (focused === view.send && stopping && !view.cancel.disabled) view.cancel.focus({ preventScroll: true });
    if (focused === view.cancel && !stopping) {
        (view.send.disabled ? view.draft : view.send).focus({ preventScroll: true });
    }
    view.root.querySelectorAll<HTMLButtonElement>('[data-action=retry-turn]').forEach(button => {
        button.disabled = state.pending || state.working || !!state.session?.remoteResumeBlocked || (state.session?.hostId && state.session.status === 'interrupted') || !providerAvailable(state.provider);
    });
    view.workspaceButton.disabled = state.pending || state.picking;
    view.refresh.disabled = state.refreshing;
    view.refresh.textContent = state.refreshing ? translate('runtime_pane_view_checking') : translate('runtime_pane_view_check_again');
    const transcriptOwnsStatus = !!state.session && !state.pending && !state.picking
        && state.session.status !== 'idle' && !!view.transcript.querySelector('.runtime-message-status');
    view.status.hidden = state.queued || (!state.canCallAgent && (state.status === translate('runtime_pane_view_ready') || transcriptOwnsStatus));
    view.status.replaceChildren(
        statusDot(state.working ? 'running' : state.session?.status || 'idle'),
        create('span', '', state.status),
    );
    if (state.canCallAgent) view.status.append(actionButton('call-agent', translate('runtime_pane_view_call_to_desk'), 'pane-call-agent'));

    const unavailable = !providerAvailable(state.provider);
    const signedOut = state.provider?.authStatus === 'unauthenticated';
    view.availability.hidden = !unavailable && !signedOut;
    view.availabilityTitle.textContent = signedOut ? translate('runtime_pane_view_cli_reports_not_signed_in') : state.session
        ? translate('runtime_pane_view_cli_for_this_session_is_unavailable')
        : state.installedAny ? translate('runtime_pane_view_choose_an_available_cli') : translate('runtime_pane_view_cli_not_installed');
    view.availabilityHint.textContent = signedOut ? translate('runtime_pane_view_sign_in_using_the_cli_on_this') : state.session
        ? translate('runtime_pane_view_check_cli_configuration_or_start_a_new')
        : translate('runtime_pane_view_install_or_enable_acli_in_settings');
    view.root.classList.toggle('pane-running', state.working);
}

export function createEmptyWorkspace(ready: boolean): HTMLElement {
    const root = create('section', 'workspace-empty');
    root.setAttribute('aria-label', translate('runtime_pane_view_chat_workspace'));
    const content = create('div', 'workspace-empty-content');
    content.append(
        create('h2', '', ready ? translate('runtime_pane_view_no_open_chats') : translate('runtime_pane_view_connecting')),
        create('p', '', translate('runtime_pane_view_start_a_new_conversation_or_reopen_one')),
    );
    const action = actionButton('empty-new-chat', translate('runtime_pane_view_new_chat'), 'workspace-empty-action');
    action.disabled = !ready;
    action.title = shortcutLabel('newChat');
    content.append(action);
    root.append(content);
    return root;
}
