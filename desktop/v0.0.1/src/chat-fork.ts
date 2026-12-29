import { t } from './i18n.js';
import type { ChatMessage, ChatSession, ForkSessionInput } from './runtime-client.js';

export function forkBoundaries(messages: ChatMessage[]): Map<string, number> {
    const boundaries = new Map<string, number>();
    for (let index = 0; index < messages.length; index += 2) {
        const user = messages[index];
        const assistant = messages[index + 1];
        if (user.role !== 'user' || user.status !== 'completed') break;

        boundaries.set(user.id, index);
        if (!assistant || assistant.role !== 'assistant' || user.turnId !== assistant.turnId
            || assistant.status !== 'completed') break;

        boundaries.set(assistant.id, index + 2);
    }

    return boundaries;
}

export function forkPreview(messages: ChatMessage[], boundary?: string): ChatMessage[] | undefined {
    const boundaries = forkBoundaries(messages);
    const end = boundaries.get(boundary || messages[messages.length - 1]?.id);
    if (end === undefined || (!boundary && end !== messages.length)) return;

    return messages.slice(0, end);
}

export function forkReason(session: ChatSession | undefined, busy: boolean, supported: boolean): string {
    if (!session) return t('Start a conversation first.', 'Hãy bắt đầu hội thoại trước.');
    if (!supported) return t('Update Clawen to branch or duplicate chats.', 'Cập nhật Clawen để tách hoặc nhân bản hội thoại.');
    if (session.teamManaged) return t('Team tasks cannot be forked. Use the original team run.', 'Không thể tách tác vụ nhóm. Hãy dùng lần chạy nhóm gốc.');
    if (busy || session.status === 'running') return t('Wait for the current work to finish.', 'Chờ công việc hiện tại hoàn tất.');
    if (session.status !== 'completed') return t('Only completed conversations can be forked.', 'Chỉ có thể tách hội thoại đã hoàn thành.');

    return '';
}

export function copyConversation(messages: ChatMessage[], agentName: string): string {
    return messages.filter(message => message.content.trim()).map(message =>
        (message.role === 'user' ? t('You', 'Bạn') : agentName) + ':\n' + message.content,
    ).join('\n\n---\n\n');
}

function textNode<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text: string): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    element.className = cls;
    element.textContent = text;
    return element;
}

export function showForkDialog(
    session: ChatSession, messages: ChatMessage[], boundary: string | undefined,
    confirm: (input: ForkSessionInput) => Promise<void>, errorText: (error: unknown) => string,
): void {
    const preview = forkPreview(messages, boundary);
    if (!preview) return;

    const branch = !!boundary;
    const selected = messages.find(message => message.id === boundary);
    const label = branch ? t('Branch conversation', 'Tách hội thoại') : t('Duplicate conversation', 'Nhân bản hội thoại');
    const dialog = document.createElement('dialog');
    dialog.className = 'chat-fork-dialog';
    dialog.setAttribute('aria-label', label);

    const header = textNode('h2', '', label);
    const source = textNode('p', 'fork-source-title', session.title);
    const detail = textNode('p', 'fork-dialog-detail', branch
        ? (selected?.role === 'user' ? t('Start a new chat before this request.', 'Tạo hội thoại mới trước yêu cầu này.')
            : t('Start a new chat after this response.', 'Tạo hội thoại mới sau phản hồi này.'))
        : t('Create a new chat with the completed conversation.', 'Tạo hội thoại mới với hội thoại đã hoàn thành.'));
    const count = textNode('strong', '', preview.length + (preview.length === 1 ? t(' message', ' tin nhắn') : t(' messages', ' tin nhắn')));
    const sample = textNode('p', 'fork-dialog-sample', preview.length
        ? (preview[preview.length - 1].content.replace(/\s+/g, ' ').slice(0, 180) || t('Empty response', 'Phản hồi trống'))
        : t('No earlier messages. The new chat starts empty.', 'Không có tin nhắn trước đó. Hội thoại mới bắt đầu trống.'));
    const summary = textNode('div', 'fork-dialog-preview', '');
    summary.append(count, sample);
    const scope = textNode('p', 'fork-dialog-detail', preview.length ? t('The original stays unchanged. Your first new request includes bounded recent chat context, not a cloned provider session. Team approvals and tool history are not copied.',
        'Hội thoại gốc không thay đổi. Yêu cầu mới đầu tiên chỉ dùng ngữ cảnh trò chuyện gần đây trong giới hạn, không sao chép phiên provider. Quyền phê duyệt nhóm và lịch sử công cụ không được sao chép.')
        : t('The original stays unchanged. No provider session, team approvals or tool history are copied.',
            'Hội thoại gốc không thay đổi. Không sao chép phiên provider, quyền phê duyệt nhóm hoặc lịch sử công cụ.'));
    const notice = textNode('p', 'fork-dialog-error', '');
    notice.setAttribute('role', 'alert');
    notice.hidden = true;

    const cancel = textNode('button', 'fork-dialog-cancel', t('Cancel', 'Hủy'));
    const submit = textNode('button', 'fork-dialog-submit', label);
    cancel.type = submit.type = 'button';
    const actions = textNode('footer', 'fork-dialog-actions', '');
    actions.append(cancel, submit);
    dialog.append(header, source, detail, summary, scope, notice, actions);

    let busy = false;
    cancel.onclick = () => dialog.close();
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    submit.onclick = async () => {
        if (busy) return;

        busy = true;
        cancel.disabled = submit.disabled = true;
        submit.textContent = t('Creating…', 'Đang tạo…');
        notice.hidden = true;
        try {
            await confirm({ sessionId: session.id, ...(boundary ? { throughMessageId: boundary } : {}) });
            dialog.close();
        } catch (error) {
            notice.textContent = errorText(error);
            notice.hidden = false;
            submit.textContent = label;
            cancel.disabled = submit.disabled = false;
            busy = false;
        }
    };

    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
}
