import { t } from './i18n.js';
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
    root.setAttribute('aria-label', t('Chat pane', 'Khung hội thoại'));
    root.innerHTML = `
        <div class="pane-tabbar">
            <div data-part="tabs" class="pane-tabs" role="tablist" aria-label="${t('Open sessions', 'Phiên đang mở')}"></div>
            <div class="pane-actions" role="group" aria-label="${t('Chat controls', 'Điều khiển hội thoại')}">
                <button type="button" data-action="next-pane" data-part="switch-pane" class="pane-icon pane-switch" title="${t('Switch chat pane', 'Chuyển khung hội thoại')}" aria-label="${t('Switch chat pane', 'Chuyển khung hội thoại')}">${t('Pane', 'Khung')}</button>
                <button type="button" data-action="new-tab" class="pane-icon" title="${t('New chat', 'Hội thoại mới')}" aria-label="${t('New chat', 'Hội thoại mới')}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg></button>
                <details class="pane-layout-menu">
                    <summary class="pane-icon" title="${t('Chat layout', 'Bố cục hội thoại')}" aria-label="${t('Chat layout', 'Bố cục hội thoại')}"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M10 4v12"/></svg></summary>
                    <div class="pane-layout-options">
                        <button type="button" data-action="split-horizontal" class="pane-layout-option"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M10 4v12"/></svg><span>${t('Split side by side', 'Tách cạnh nhau')}</span></button>
                        <button type="button" data-action="split-vertical" class="pane-layout-option"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M3 10h14"/></svg><span>${t('Split top and bottom', 'Tách trên dưới')}</span></button>
                        <button type="button" data-action="add-pane" data-part="add-pane" class="pane-layout-option"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5"/><path d="M9 4v12m1-6h7M13.5 5.5v3m-1.5-1.5h3"/></svg><span>${t('Add third pane', 'Thêm khung thứ ba')}</span></button>
                        <button type="button" data-action="close-pane" data-part="close-pane" class="pane-layout-option"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg><span>${t('Close pane', 'Đóng khung')}</span></button>
                    </div>
                </details>
            </div>
        </div>
        <header class="pane-heading">
            <div data-part="heading" class="pane-title"></div>
            <div data-part="context" class="pane-context"></div>
        </header>
        <article data-part="transcript" class="pane-transcript" aria-label="${t('Conversation history', 'Lịch sử hội thoại')}"></article>
        <footer class="pane-bottom">
            <div data-part="status" class="pane-status" role="status"></div>
            <div class="pane-composer">
                <div data-part="availability" class="pane-availability" hidden>
                    <div class="availability-copy"><strong data-part="availability-title"></strong><span data-part="availability-hint"></span></div>
                    <button type="button" data-action="provider-settings" class="pane-secondary">${t('CLI settings', 'Cài đặt CLI')}</button>
                    <button type="button" data-action="refresh-provider" data-part="refresh" class="pane-secondary">${t('Check again', 'Kiểm tra lại')}</button>
                </div>
                <textarea data-part="draft" class="pane-draft" aria-label="${t('Enter request', 'Nhập yêu cầu')}" placeholder="${t('Ask anything…', 'Hỏi bất cứ điều gì…')}"></textarea>
                <div class="pane-composer-controls">
                    <div data-part="setup" class="pane-setup">
                        <details class="pane-menu"><summary data-part="agent-choice" aria-label="${t('Select agent', 'Chọn agent')}"></summary><div data-part="agent-options" class="pane-options"></div></details>
                        <details class="pane-menu"><summary data-part="provider-choice" aria-label="${t('Select CLI', 'Chọn CLI')}"></summary><div data-part="provider-options" class="pane-options"></div></details>
                        <button type="button" data-action="pick-workspace" data-part="workspace-button" class="pane-workspace-button" aria-label="${t('Choose working directory', 'Chọn thư mục làm việc')}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5h5l2 2h8v9H2.5Z"/></svg><span data-part="workspace-label">${t('Select folder', 'Chọn thư mục')}</span><svg class="control-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg></button>
                    </div>
                    <div class="pane-composer-options">
                        <div data-part="host-row" class="pane-host-row" hidden>
                            <label class="pane-host-select-label"><svg class="host-icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4" width="14" height="10" rx="1.5"/><path d="M7 17h6m-3-3v3"/></svg><select data-part="host-select" aria-label="${t('Execution host', 'Máy thực thi')}"></select></label>
                            <button type="button" data-part="host-probe" data-action="discover-remote-cli" class="pane-secondary" hidden>${t('Discover CLI', 'Tìm CLI')}</button>
                            <span data-part="host-notice" class="pane-host-notice" role="status"></span>
                        </div>
                        <div data-part="lead-mode" class="lead-mode" hidden></div>
                    </div>
                    <div class="pane-send-actions">
                        <button type="button" data-action="cancel" data-part="cancel" class="pane-cancel" aria-label="${t('Stop', 'Dừng')}" hidden><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="5" y="5" width="10" height="10" rx="1.7" fill="currentColor" stroke="none"/></svg></button>
                        <button type="button" data-action="send" data-part="send" class="pane-send" aria-label="${t('Send request', 'Gửi yêu cầu')}" title="${t('Send request (Enter)', 'Gửi yêu cầu (Enter)')}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 15V5m-4.5 4.5L10 5l4.5 4.5"/></svg></button>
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
    view.switchPane.textContent = paneCount + t(paneCount === 1 ? ' pane' : ' panes', ' khung');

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
        const title = session?.title || (agent.id ? agent.name : t('New chat', 'Hội thoại mới'));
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
            labelControl(close, t('Close chat ', 'Đóng hội thoại ') + title);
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
    const summary = create('summary', 'pane-permission', t('Read-only', 'Chỉ đọc'));
    const shield = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    shield.setAttribute('viewBox', '0 0 20 20');
    shield.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M10 2.5 16 5v4c0 4-2.5 6.5-6 8.5C6.5 15.5 4 13 4 9V5Z');
    shield.append(path);
    summary.prepend(shield);
    summary.append(dropdownChevron());
    labelControl(summary, t('Permissions: read-only', 'Quyền: chỉ đọc'));

    const content = create('div', 'pane-options permission-options');
    const scope = personal
        ? t('Personal chat uses a private app folder, not a project.', 'Hội thoại cá nhân dùng thư mục riêng của ứng dụng, không phải dự án.')
        : t('Uses the selected working directory.', 'Sử dụng thư mục làm việc đã chọn.');

    const settings = actionButton('permission-settings', t('Agent settings', 'Cài đặt agent'), 'permission-settings-link');
    settings.dataset.permissionAgent = agent.id;

    content.append(
        create('strong', '', t('Read-only access', 'Quyền chỉ đọc')),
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
    view.heading.textContent = session?.title || t('New chat', 'Hội thoại mới');
    const remote = !!tab.hostId;
    const personal = !remote && (!tab.workingDir || !!(session && 'personal' in session && session.personal));
    view.context.textContent = remote ? model.remoteHostName || t('Remote', 'Từ xa') : personal ? t('Personal', 'Cá nhân') : projectName(tab.workingDir);
    view.context.title = remote ? [model.remoteHostName, tab.workingDir].filter(Boolean).join(' · ') : personal ? t('Personal', 'Cá nhân') : tab.workingDir;
    view.draft.placeholder = agent.id ? t('Message ', 'Nhắn ') + agent.name + '…' : t('Create an AI agent to get started…', 'Tạo AI agent để bắt đầu…');
    view.setup.hidden = !!session;

    const folder = create('span', 'pane-footer-path', remote ? model.remoteHostName || t('Remote', 'Từ xa') : personal ? t('Personal', 'Cá nhân') : projectName(tab.workingDir));
    if (!personal) folder.title = tab.workingDir;
    const permission = agent.id && (tab.provider === 'codex' || tab.provider === 'claude')
        ? [permissionMenu(tab.provider, personal, agent)] : [];
    const providerLabel = create('span', 'pane-footer-provider');
    if (provider) providerLabel.append(providerMark(provider.id));
    providerLabel.append(create('span', '', provider?.name || tab.provider || t('No CLI selected', 'Chưa chọn CLI')));
    view.footer.replaceChildren(...(session ? [...(session.teamManaged || !provider || !model.modelPickerSupported ? [providerLabel] : []), folder, ...permission] : permission));

    if (session) return;

    const agentName = agent.name || t('Agent', 'Agent');
    view.agentChoice.replaceChildren(avatar(agent), create('span', '', agentName), dropdownChevron());
    labelControl(view.agentChoice, t('Select agent', 'Chọn agent') + ': ' + agentName);
    view.agentOptions.replaceChildren(...agents.map(item => {
        const button = option('pick-agent', item.id, item.name, item.role, item.id === agent.id);
        button.prepend(avatar(item));
        return button;
    }));

    view.providerChoice.replaceChildren();
    if (provider) view.providerChoice.append(providerMark(provider.id));
    const providerName = provider?.name || t('Select CLI', 'Chọn CLI');
    view.providerChoice.append(create('span', '', providerName), dropdownChevron());
    labelControl(view.providerChoice, t('Select CLI', 'Chọn CLI') + ': ' + providerName);
    const items = providers.map(item => {
        const detail = item.enabled === false ? t('Disabled in Settings', 'Đã tắt trong Cài đặt') : item.installed ? t('CLI detected', 'Đã phát hiện CLI') : t('CLI not detected', 'Chưa phát hiện CLI');
        const button = option('pick-provider', item.id, item.name, detail, item.id === tab.provider);
        button.prepend(providerMark(item.id));
        button.disabled = !providerAvailable(item);
        return button;
    });
    view.providerOptions.replaceChildren(...(items.length ? items : [create('p', 'pane-options-empty', t('No CLI available.', 'Chưa có CLI khả dụng.'))]));

    view.workspaceButton.hidden = remote;
    view.workspaceLabel.textContent = tab.workingDir ? projectName(tab.workingDir) : t('Personal', 'Cá nhân');
    labelControl(view.workspaceButton, t('Choose a project or folder', 'Chọn dự án hoặc thư mục') + ': ' + (tab.workingDir || view.workspaceLabel.textContent));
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
            create('span', '', t('Team-owned transcript · Manage execution in Tasks', 'Hội thoại nhóm · Điều khiển thực thi trong Tác vụ')),
            actionButton('open-team-tasks', t('Tasks', 'Tác vụ'), 'pane-call-agent'),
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
    const cancelLabel = state.queued ? t('Cancel send', 'Hủy gửi') : t('Stop', 'Dừng');
    const cancelPendingLabel = state.queued ? t('Cancelling send…', 'Đang hủy gửi…') : t('Stopping…', 'Đang dừng…');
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
    view.refresh.textContent = state.refreshing ? t('Checking…', 'Đang kiểm tra…') : t('Check again', 'Kiểm tra lại');
    const transcriptOwnsStatus = !!state.session && !state.pending && !state.picking
        && state.session.status !== 'idle' && !!view.transcript.querySelector('.runtime-message-status');
    view.status.hidden = state.queued || (!state.canCallAgent && (state.status === t('Ready', 'Sẵn sàng') || transcriptOwnsStatus));
    view.status.replaceChildren(
        statusDot(state.working ? 'running' : state.session?.status || 'idle'),
        create('span', '', state.status),
    );
    if (state.canCallAgent) view.status.append(actionButton('call-agent', t('Call to desk', 'Gọi về bàn'), 'pane-call-agent'));

    const unavailable = !providerAvailable(state.provider);
    const signedOut = state.provider?.authStatus === 'unauthenticated';
    view.availability.hidden = !unavailable && !signedOut;
    view.availabilityTitle.textContent = signedOut ? t('CLI reports not signed in', 'CLI báo chưa đăng nhập') : state.session
        ? t('CLI for this session is unavailable', 'CLI của phiên này chưa khả dụng')
        : state.installedAny ? t('Choose an available CLI', 'Chọn CLI khả dụng') : t('CLI not installed', 'Chưa cài CLI');
    view.availabilityHint.textContent = signedOut ? t('Sign in using the CLI on this device.', 'Đăng nhập trực tiếp bằng CLI trên máy này.') : state.session
        ? t('Check CLI configuration or start a new chat.', 'Kiểm tra cấu hình CLI hoặc tạo hội thoại mới.')
        : t('Install or enable a CLI in Settings, then check again.', 'Cài hoặc bật CLI trong Cài đặt, sau đó kiểm tra lại.');
    view.root.classList.toggle('pane-running', state.working);
}

export function createEmptyWorkspace(ready: boolean): HTMLElement {
    const root = create('section', 'workspace-empty');
    root.setAttribute('aria-label', t('Chat workspace', 'Không gian hội thoại'));
    const content = create('div', 'workspace-empty-content');
    content.append(
        create('h2', '', ready ? t('No open chats', 'Không có hội thoại đang mở') : t('Connecting…', 'Đang kết nối…')),
        create('p', '', t('Start a new conversation or reopen one from the sidebar.', 'Tạo hội thoại mới hoặc mở lại từ danh sách bên trái.')),
    );
    const action = actionButton('empty-new-chat', t('New chat', 'Hội thoại mới'), 'workspace-empty-action');
    action.disabled = !ready;
    action.title = shortcutLabel('newChat');
    content.append(action);
    root.append(content);
    return root;
}
