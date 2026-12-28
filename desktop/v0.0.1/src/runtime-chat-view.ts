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

export function statusLabel(status: RunStatus): string {
    return statusLabels[status];
}

export function projectName(path: string): string {
    return path.split(/[\\/]/).filter(Boolean).pop() || path || 'Thư mục làm việc';
}

export function timeLabel(value: string): string {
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

export function create<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className = '',
    text = '',
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

export function avatar(agent: AgentIdentity, className = ''): HTMLImageElement {
    const image = create('img', className);
    if (agent.avatar) image.src = 'avatars/' + agent.avatar + '.png';
    else image.hidden = true;
    image.alt = '';
    return image;
}

export function statusDot(status: RunStatus): HTMLElement {
    const dot = create('span', 'session-dot status-' + status);
    dot.title = statusLabel(status);
    dot.setAttribute('aria-label', statusLabel(status));
    return dot;
}

export function actionButton(action: string, label: string, className = ''): HTMLButtonElement {
    const button = create('button', className, label);
    button.type = 'button';
    button.dataset.action = action;
    return button;
}

export function renderSidebar(
    agents: AgentIdentity[],
    selected: string,
    openSessions: Set<string>,
    sessions: ChatSession[],
    providers: Provider[],
    query: string,
): void {
    const identities = new Map(agents.map(agent => [agent.id, agent]));
    const providerNames = new Map(providers.map(provider => [provider.id, provider.name]));
    const folders = new Map<string, ChatSession[]>();
    const list = element('conversationList');
    const collapsed = new Set([...list.querySelectorAll<HTMLDetailsElement>('details:not([open])')]
        .map(group => group.dataset.path));

    for (const session of sessions) {
        const agent = identities.get(session.agentId);
        const searchable = [session.title, session.workingDir, providerNames.get(session.provider), agent?.name]
            .join(' ').toLocaleLowerCase();
        if (query && !searchable.includes(query)) continue;

        const items = folders.get(session.workingDir) || [];
        items.push(session);
        folders.set(session.workingDir, items);
    }

    const groups: HTMLElement[] = [];

    for (const [path, items] of folders) {
        const group = create('details', 'workspace-group');
        group.dataset.path = path;
        group.open = !!query || !collapsed.has(path);
        const heading = create('summary', 'workspace-group-heading');
        const folder = create('span', 'folder-mark');
        folder.setAttribute('aria-hidden', 'true');
        heading.title = path;
        heading.append(folder, create('span', 'workspace-group-title', projectName(path)),
            create('span', 'workspace-group-count', String(items.length)));
        group.append(heading);

        for (const session of items) {
            const agent = identities.get(session.agentId);
            if (!agent) continue;

            const row = create('button', 'session-row');
            row.type = 'button';
            row.dataset.session = session.id;
            row.classList.toggle('selected', session.id === selected);
            row.classList.toggle('session-open', openSessions.has(session.id));
            row.setAttribute('aria-current', String(session.id === selected));
            row.title = session.title + ' · ' + statusLabel(session.status) + ' · Shift + click để mở cạnh nhau';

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
        empty.textContent = query ? 'Không tìm thấy hội thoại.' : 'Chưa có dự án. Tạo hội thoại mới để bắt đầu.';
        groups.push(empty);
    }

    list.replaceChildren(...groups);
    element('conversationLabel').textContent = 'Dự án';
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
    transcript: HTMLElement,
    messages: ChatMessage[],
    agent: AgentIdentity,
    loading: boolean,
    error: string,
    newSession: boolean,
): void {
    const scrollTop = transcript.scrollTop;
    const stickToBottom = transcript.scrollHeight - scrollTop - transcript.clientHeight < 80;
    const container = create('div', 'transcript-inner');

    if (loading && !messages.length) container.append(create('p', 'runtime-empty', 'Đang tải hội thoại…'));

    for (const message of messages) container.append(renderMessage(message, agent));

    if (!loading && !messages.length) {
        container.append(create('p', 'runtime-empty', newSession
            ? 'Gửi yêu cầu đầu tiên để tạo hội thoại.'
            : 'Chưa có tin nhắn trong hội thoại này.'));
    }

    if (error) container.append(create('p', 'runtime-error', error));

    transcript.replaceChildren(container);
    transcript.scrollTop = stickToBottom ? transcript.scrollHeight : scrollTop;
}

export function updateVisibleMessage(transcript: HTMLElement, message: ChatMessage): boolean {
    const content = transcript.querySelector<HTMLElement>(
        '[data-message-id="' + CSS.escape(message.id) + '"] .runtime-content',
    );

    if (!content) return false;

    const stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
    renderMarkdown(content, message.content);

    if (stickToBottom) transcript.scrollTop = transcript.scrollHeight;

    return true;
}

export function updateRunningDuration(transcript: HTMLElement, message: ChatMessage | undefined): void {
    if (!message || message.status !== 'running') return;

    const label = transcript.querySelector<HTMLElement>(
        '[data-message-id="' + CSS.escape(message.id) + '"] .runtime-message-status span:last-child',
    );
    if (label) label.textContent = statusLabel('running') + ' · ' + elapsedTime(message.createdAt);
}

export function configureRuntimeChrome(): void {
    document.title = 'Clawen · v0.0.2';
    document.body.classList.add('runtime-live');
    element('workspaceRail').hidden = false;
    element('previewNavigation').hidden = true;
    element('previewChat').hidden = true;
    element('paneWorkspace').hidden = false;
    element('officeMetaLabel').textContent = 'Không gian làm việc';
    document.querySelector<HTMLElement>('.office-caption')!.textContent = '6 agent';
    document.querySelector<HTMLElement>('.office-footer .section-label')!.textContent = 'Hoạt động';
    element('officeActivityTime').hidden = true;

    element('railPrimary').prepend(element('sidebarToggle'));
    element('railPrimary').append(element('terminalButton'));
    element('railUtilities').append(element('layoutButton'), element('themeButton'), element('settingsBottom'));

    for (const button of document.querySelectorAll<HTMLButtonElement>('.workspace-rail button')) {
        button.classList.add('rail-button');
        button.title ||= button.getAttribute('aria-label') || '';
    }
}
