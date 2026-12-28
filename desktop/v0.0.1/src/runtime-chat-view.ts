import type { AgentIdentity, ChatMessage, ChatSession, Provider, RunStatus } from './runtime-client.js';

export const element = <T extends HTMLElement = HTMLElement>(id: string): T =>
    document.getElementById(id) as T;

const statusLabels: Record<RunStatus, string> = {
    idle: 'Sẵn sàng',
    running: 'Đang thực thi',
    completed: 'Hoàn thành',
    failed: 'Có lỗi',
    cancelled: 'Đã hủy',
    interrupted: 'Bị gián đoạn',
};

export function statusLabel(status: RunStatus): string {
    return statusLabels[status];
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

export function renderRoster(
    agents: AgentIdentity[],
    selected: string,
    sessions: ChatSession[],
    query: string,
    team: string,
): void {
    const byAgent = new Map<string, ChatSession[]>();

    for (const session of sessions) {
        const list = byAgent.get(session.agentId) ?? [];
        list.push(session);
        byAgent.set(session.agentId, list);
    }

    const nodes: HTMLElement[] = [];

    for (const agent of agents) {
        const agentSessions = byAgent.get(agent.id) ?? [];
        const active = agentSessions.some(session => session.status === 'running');
        const subject = agentSessions[0]?.title || 'Chưa có hội thoại';
        const matchesTeam = !team || (team === 'development'
            ? ['black', 'orange', 'cat4'].includes(agent.id)
            : ['calico', 'cat5', 'cat6'].includes(agent.id));
        const searchable = [agent.name, agent.role, ...agentSessions.map(s => s.title)].join(' ').toLocaleLowerCase();

        if (!matchesTeam || (query && !searchable.includes(query))) continue;

        const button = create('button', 'conversation');
        button.dataset.agent = agent.id;
        button.classList.toggle('selected', agent.id === selected);
        button.setAttribute('aria-current', String(agent.id === selected));

        const avatar = create('img');
        avatar.src = 'avatars/' + agent.id + '.png';
        avatar.alt = '';

        const info = create('div', 'conv-txt');
        info.append(create('strong', '', agent.name + ' · ' + agent.role), create('small', '', subject));
        button.append(avatar, info);

        if (active) button.append(create('span', 'active-dot'));

        nodes.push(button);
    }

    element('conversationList').replaceChildren(...(nodes.length
        ? nodes
        : [create('p', 'runtime-empty', 'Không tìm thấy hội thoại.')]));
}

export function renderSessionHeader(
    agent: AgentIdentity,
    session: ChatSession | undefined,
    sessions: ChatSession[],
    providers: Provider[],
): void {
    const provider = providers.find(item => item.id === session?.provider);
    element<HTMLImageElement>('chatAvatar').src = 'avatars/' + agent.id + '.png';
    element('chatName').textContent = agent.name + ' · ' + agent.role;
    element('chatTitle').textContent = session?.title || 'Hội thoại mới';
    element('modelButton').textContent = provider?.name || session?.provider || 'Chọn provider';
    element('modelSelect').textContent = provider?.name || 'Chọn hội thoại';

    const picker = element<HTMLSelectElement>('runtimeSession');
    const placeholder = create('option', '', 'Hội thoại của ' + agent.name);
    placeholder.value = '';
    picker.replaceChildren(placeholder);

    for (const item of sessions) {
        const option = create('option', '', item.title + ' · ' + statusLabel(item.status));
        option.value = item.id;
        picker.append(option);
    }

    picker.value = session?.id || '';
    const path = element('runtimeWorkspace');
    path.textContent = session?.workingDir || 'Chưa chọn thư mục làm việc';
    path.title = session?.workingDir || '';
}

export function renderMessages(messages: ChatMessage[], loading: boolean, error: string): void {
    const transcript = element('transcript');
    const scrollTop = transcript.scrollTop;
    const stickToBottom = transcript.scrollHeight - scrollTop - transcript.clientHeight < 80;
    const nodes: HTMLElement[] = [];

    if (loading) nodes.push(create('p', 'runtime-empty', 'Đang tải hội thoại…'));

    for (const message of messages) {
        const user = message.role === 'user';
        const bubble = create('div', user ? 'human runtime-message' : 'assistant-text runtime-message');
        bubble.dataset.messageId = message.id;
        bubble.dataset.role = message.role;
        const content = create('div', 'runtime-content', message.content);
        bubble.append(content);

        if (!user && !message.content && message.status === 'running') {
            content.textContent = 'Đang chờ phản hồi…';
        }

        if (!user && message.error) {
            bubble.append(create('div', 'runtime-error', message.error));
        }

        if (!user && ['failed', 'cancelled', 'interrupted'].includes(message.status)) {
            bubble.append(create('div', 'runtime-message-status', statusLabel(message.status)));
        }

        nodes.push(bubble);
    }

    if (!loading && messages.length === 0) {
        nodes.push(create('p', 'runtime-empty', 'Bắt đầu một hội thoại mới.'));
    }

    if (error) nodes.push(create('p', 'runtime-error', error));

    transcript.replaceChildren(...nodes);

    transcript.scrollTop = stickToBottom ? transcript.scrollHeight : scrollTop;
}

export function updateVisibleMessage(message: ChatMessage): boolean {
    const transcript = element('transcript');
    const content = transcript.querySelector<HTMLElement>(
        '[data-message-id="' + CSS.escape(message.id) + '"] .runtime-content',
    );

    if (!content) return false;

    const stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
    content.textContent = message.content;

    if (stickToBottom) transcript.scrollTop = transcript.scrollHeight;

    return true;
}

export function configureRuntimeChrome(): void {
    document.title = 'Clawen · v0.0.2';
    document.body.classList.add('runtime-live');
    for (const node of document.querySelectorAll<HTMLElement>('.top-title span, .sidebar-footer span')) {
        node.textContent = 'v0.0.2';
    }

    document.querySelector<HTMLElement>('.preview-label')!.textContent = 'Agent runtime';
    document.querySelector<HTMLElement>('.office-caption')!.textContent = '6 agent · trạng thái thật';
    document.querySelector<HTMLElement>('.office-footer .section-label')!.textContent = 'Hoạt động agent';
    document.querySelector<HTMLElement>('.preview-note')!.textContent = 'AI dùng CLI đã cài trên máy · chỉ đọc theo mặc định';
    element('transcript').setAttribute('aria-label', 'Lịch sử hội thoại');
    element('draft').setAttribute('aria-label', 'Nhập tin nhắn');
    element('sendButton').setAttribute('aria-label', 'Gửi tin nhắn');
    element('modelButton').title = 'Provider AI';
    element('runtimeSessionRow').hidden = false;
}
