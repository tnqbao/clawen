import type { AgentIdentity, ChatMessage, ChatSession, Provider, RunStatus } from './runtime-client.js';
import { renderMarkdown } from './runtime-markdown.js';

export const element = <T extends HTMLElement = HTMLElement>(id: string): T =>
    document.getElementById(id) as T;

const statusLabels: Record<RunStatus, string> = {
    idle: 'Sẵn sàng',
    running: 'Đang chạy',
    completed: 'Hoàn thành',
    failed: 'Có lỗi',
    cancelled: 'Đã hủy',
    interrupted: 'Bị gián đoạn',
};

export interface NewSessionSetup {
    provider: string;
    workingDir: string;
}

export function statusLabel(status: RunStatus): string {
    return statusLabels[status];
}

export function projectName(path: string): string {
    return path.split(/[\\/]/).filter(Boolean).pop() || path || 'Thư mục làm việc';
}

function timeLabel(value: string): string {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';

    const today = new Date().toDateString() === date.toDateString();
    return date.toLocaleString('vi-VN', today
        ? { hour: '2-digit', minute: '2-digit' }
        : { day: '2-digit', month: '2-digit' });
}

function elapsedTime(start: string, end?: string): string {
    const from = Date.parse(start);
    const until = end ? Date.parse(end) : Date.now();
    if (!Number.isFinite(from) || !Number.isFinite(until)) return '';

    const seconds = Math.max(0, Math.floor((until - from) / 1000));
    return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'p ' + (seconds % 60) + 's';
}

function create<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className = '',
    text = '',
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

function avatar(agent: AgentIdentity, className = ''): HTMLImageElement {
    const image = create('img', className);
    image.src = 'avatars/' + agent.id + '.png';
    image.alt = '';
    return image;
}

function statusDot(status: RunStatus): HTMLElement {
    const dot = create('span', 'session-dot status-' + status);
    dot.title = statusLabel(status);
    dot.setAttribute('aria-label', statusLabel(status));
    return dot;
}

export function renderRoster(
    agents: AgentIdentity[],
    selectedAgent: string,
    selectedSession: string,
    sessions: ChatSession[],
    providers: Provider[],
    query: string,
): void {
    const identities = new Map(agents.map(agent => [agent.id, agent]));
    const providerNames = new Map(providers.map(provider => [provider.id, provider.name]));
    const documents = new Map<string, ChatSession[]>();
    const active = new Set(sessions.filter(session => session.status === 'running').map(session => session.agentId));

    for (const session of sessions) {
        const agent = identities.get(session.agentId);
        const searchable = [session.title, session.workingDir, providerNames.get(session.provider), agent?.name]
            .join(' ').toLocaleLowerCase();

        if (query && !searchable.includes(query)) continue;

        const group = documents.get(session.workingDir) ?? [];
        group.push(session);
        documents.set(session.workingDir, group);
    }

    const groups: HTMLElement[] = [];

    for (const [path, items] of documents) {
        const group = create('section', 'workspace-group');
        const heading = create('div', 'workspace-group-heading');
        const folder = create('span', 'folder-mark');
        folder.setAttribute('aria-hidden', 'true');
        const title = create('span', 'workspace-group-title', projectName(path));
        const count = create('span', 'workspace-group-count', String(items.length));
        heading.title = path;
        heading.append(folder, title, count);
        group.append(heading);

        for (const session of items) {
            const agent = identities.get(session.agentId);
            if (!agent) continue;

            const row = create('button', 'session-row');
            row.type = 'button';
            row.dataset.session = session.id;
            row.classList.toggle('selected', session.id === selectedSession);
            row.setAttribute('aria-current', String(session.id === selectedSession));
            row.title = session.title + ' · ' + statusLabel(session.status);

            const info = create('div', 'session-info');
            info.append(
                create('strong', '', session.title || 'Hội thoại mới'),
                create('small', '', agent.name + ' · ' + (providerNames.get(session.provider) || session.provider)),
            );

            const meta = create('span', 'session-meta');
            meta.append(statusDot(session.status), create('time', '', timeLabel(session.updatedAt)));
            row.append(avatar(agent), info, meta);
            group.append(row);
        }

        groups.push(group);
    }

    if (!groups.length) {
        const empty = create('div', 'sidebar-empty');
        empty.append(
            create('strong', '', query ? 'Không tìm thấy hội thoại' : 'Chưa có hội thoại'),
            create('span', '', query ? 'Thử tìm theo tên, agent hoặc dự án.' : 'Tạo hội thoại mới để bắt đầu làm việc.'),
        );
        groups.push(empty);
    }

    element('conversationList').replaceChildren(...groups);
    element('conversationLabel').textContent = 'Dự án · ' + sessions.length;

    const roster = agents.map(agent => {
        const item = create('button', 'agent-chip');
        item.type = 'button';
        item.dataset.agent = agent.id;
        item.classList.toggle('selected', agent.id === selectedAgent);
        item.title = agent.name + ' · ' + agent.role;
        item.setAttribute('aria-pressed', String(agent.id === selectedAgent));
        item.append(avatar(agent), create('span', '', agent.name), statusDot(active.has(agent.id) ? 'running' : 'idle'));
        return item;
    });

    element('agentsRoster').replaceChildren(...roster);
    element('agentsCount').textContent = active.size ? active.size + ' đang chạy' : agents.length + ' agent';
}

export function renderSessionHeader(
    agent: AgentIdentity,
    session: ChatSession | undefined,
    providers: Provider[],
): void {
    const provider = providers.find(item => item.id === session?.provider);
    element<HTMLImageElement>('chatAvatar').src = 'avatars/' + agent.id + '.png';
    element('chatName').textContent = agent.name + ' · ' + agent.role;
    element('chatTitle').textContent = session?.title || 'Hội thoại mới';
    element('modelButton').textContent = provider?.name || session?.provider || 'CLI';
    element('modelButton').hidden = !session;
    element('runtimeWorkspace').textContent = session ? projectName(session.workingDir) : 'Workspace cá nhân';
    element('runtimeWorkspace').title = session?.workingDir || '';
    element('runtimeSetup').hidden = !!session;
    element('panel-chat').classList.toggle('runtime-new', !session);
}

function menuOption(text: string, detail: string, selected: boolean): HTMLButtonElement {
    const option = create('button', 'runtime-option');
    option.type = 'button';
    option.setAttribute('aria-pressed', String(selected));
    const info = create('span', 'runtime-option-info');
    info.append(create('strong', '', text), create('small', '', detail));
    option.append(info, create('span', 'runtime-option-check', selected ? '✓' : ''));
    return option;
}

export function renderSetup(
    agents: AgentIdentity[],
    agent: AgentIdentity,
    providers: Provider[],
    config: NewSessionSetup,
): void {
    const choice = element('runtimeAgentChoice');
    choice.replaceChildren(avatar(agent), create('span', '', agent.name));

    const options = agents.map(item => {
        const option = menuOption(item.name, item.role, item.id === agent.id);
        option.dataset.pickAgent = item.id;
        option.prepend(avatar(item));
        return option;
    });

    element('runtimeAgentOptions').replaceChildren(...options);

    const provider = providers.find(item => item.id === config.provider);
    element('runtimeProviderChoice').textContent = provider?.name || 'Chọn CLI';
    const providerOptions = providers.map(item => {
        const option = menuOption(item.name, item.installed ? 'Đã cài CLI' : 'Chưa cài CLI', item.id === config.provider);
        option.dataset.pickProvider = item.id;
        option.disabled = !item.installed;
        return option;
    });

    if (!providers.length) {
        element('runtimeProviderOptions').replaceChildren(
            create('p', 'runtime-menu-empty', 'Chưa có CLI khả dụng. Kiểm tra lại sau khi cài.'),
        );
    } else {
        element('runtimeProviderOptions').replaceChildren(...providerOptions);
    }

    element('runtimePickedPath').textContent = config.workingDir ? projectName(config.workingDir) : 'Chọn thư mục';
    element('runtimePick').title = config.workingDir || 'Chọn thư mục làm việc';
}

function welcome(agent: AgentIdentity): HTMLElement {
    const section = create('section', 'runtime-welcome');
    const logo = avatar(agent, 'welcome-avatar');
    section.append(
        logo,
        create('h1', '', 'Bắt đầu hội thoại'),
        create('p', '', 'Chọn agent, CLI và thư mục làm việc. Gửi yêu cầu của bạn trực tiếp cho agent.'),
    );
    return section;
}

function renderMessage(message: ChatMessage, agent: AgentIdentity): HTMLElement {
    const user = message.role === 'user';
    const bubble = create('article', user ? 'runtime-message user-message' : 'runtime-message agent-message');
    bubble.dataset.messageId = message.id;
    bubble.dataset.role = message.role;

    const header = create('header', 'message-header');
    if (!user) header.append(avatar(agent));

    header.append(create('strong', '', user ? 'Bạn' : agent.name), create('time', '', timeLabel(message.createdAt)));
    bubble.append(header);

    const content = create('div', 'runtime-content');
    if (user) content.textContent = message.content;
    else if (message.content) renderMarkdown(content, message.content);
    else if (message.status === 'running') content.append(create('p', 'message-wait', 'Đang chờ phản hồi…'));

    bubble.append(content);

    if (!user && message.error) {
        const details = create('details', 'runtime-run-details');
        details.append(create('summary', '', 'Chi tiết lỗi'), create('p', 'runtime-error', message.error));
        details.open = message.status === 'failed';
        bubble.append(details);
    }

    if (!user && message.status !== 'idle') {
        const status = create('div', 'runtime-message-status');
        const elapsed = elapsedTime(message.createdAt, message.status === 'running' ? undefined : message.updatedAt);
        status.append(statusDot(message.status), create('span', '', statusLabel(message.status) + (elapsed ? ' · ' + elapsed : '')));
        bubble.append(status);
    }

    return bubble;
}

export function renderMessages(
    messages: ChatMessage[],
    agent: AgentIdentity,
    loading: boolean,
    error: string,
    newSession: boolean,
): void {
    const transcript = element('transcript');
    const scrollTop = transcript.scrollTop;
    const stickToBottom = transcript.scrollHeight - scrollTop - transcript.clientHeight < 80;
    transcript.classList.toggle('runtime-welcome-transcript', newSession && !loading);
    const container = create('div', 'transcript-inner');

    if (loading && !messages.length) container.append(create('p', 'runtime-empty', 'Đang tải hội thoại…'));

    for (const message of messages) container.append(renderMessage(message, agent));

    if (!loading && messages.length === 0) {
        container.append(newSession ? welcome(agent) : create('p', 'runtime-empty', 'Chưa có tin nhắn trong hội thoại này.'));
    }

    if (error) container.append(create('p', 'runtime-error', error));

    transcript.replaceChildren(container);

    transcript.scrollTop = stickToBottom ? transcript.scrollHeight : scrollTop;
}

export function updateVisibleMessage(message: ChatMessage): boolean {
    const transcript = element('transcript');
    const content = transcript.querySelector<HTMLElement>(
        '[data-message-id="' + CSS.escape(message.id) + '"] .runtime-content',
    );

    if (!content) return false;

    const stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
    renderMarkdown(content, message.content);

    if (stickToBottom) transcript.scrollTop = transcript.scrollHeight;

    return true;
}

export function updateRunningDuration(message: ChatMessage | undefined): void {
    if (!message || message.status !== 'running') return;

    const label = element('transcript').querySelector<HTMLElement>(
        '[data-message-id="' + CSS.escape(message.id) + '"] .runtime-message-status span:last-child',
    );
    if (label) label.textContent = statusLabel('running') + ' · ' + elapsedTime(message.createdAt);
}

export function configureRuntimeChrome(): void {
    document.title = 'Clawen · v0.0.2';
    document.body.classList.add('runtime-live');

    for (const node of document.querySelectorAll<HTMLElement>('.top-title span, .sidebar-footer span')) {
        node.textContent = 'v0.0.2';
    }

    document.querySelector<HTMLElement>('.preview-label')!.textContent = 'Runtime cục bộ';
    document.querySelector<HTMLElement>('.office-caption')!.textContent = '6 agent';
    document.querySelector<HTMLElement>('.office-footer .section-label')!.textContent = 'Hoạt động';
    document.querySelector<HTMLElement>('.preview-note')!.textContent = 'CLI cục bộ · quyền chỉ đọc';
    element('officeMetaLabel').textContent = 'Không gian làm việc';
    element('officeActivityTime').hidden = true;
    element('previewNavigation').hidden = true;
    element('agentsSection').hidden = false;
    element('focusPresets').hidden = false;
    element('runtimeComposeHint').hidden = false;
    element('attachButton').hidden = true;
    element('modelSelect').hidden = true;
    element('runtimeWorkspace').hidden = false;
    element('transcript').setAttribute('aria-label', 'Lịch sử hội thoại');
    element('draft').setAttribute('aria-label', 'Nhập tin nhắn');
    element('sendButton').setAttribute('aria-label', 'Gửi tin nhắn');
    element('modelButton').title = 'Provider AI';
}
