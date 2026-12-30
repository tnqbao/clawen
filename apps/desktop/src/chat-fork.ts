import { forkLabels as labels } from './chat-fork-labels.js';
import type { ChatMessage, ChatSession, ForkSessionInput } from './runtime-client.js';

export interface ForkContext {
    session?: ChatSession;
    messages: ChatMessage[];
    supported: boolean;
    busy: boolean;
    unfinishedTeam: boolean;
}

export interface ForkAvailability {
    present: boolean;
    canBranch: boolean;
    boundaries: ReadonlyMap<string, number>;
    duplicateReason: string;
    branchReason: string;
    canCopy: boolean;
}

export interface ForkPreview {
    input: ForkSessionInput;
    sourceTitle: string;
    sourceUpdatedAt: string;
    mode: 'branch' | 'duplicate';
    boundaryRole?: ChatMessage['role'];
    messages: ChatMessage[];
}

function completedBoundaries(messages: ChatMessage[]): Map<string, number> {
    const boundaries = new Map<string, number>();
    for (let index = 0; index < messages.length; index += 2) {
        const request = messages[index];
        const response = messages[index + 1];
        if (request.role !== 'user' || request.status !== 'completed') break;

        boundaries.set(request.id, index);
        if (!response || response.role !== 'assistant' || request.turnId !== response.turnId
            || response.status !== 'completed') break;

        boundaries.set(response.id, index + 2);
    }

    return boundaries;
}

function unavailableReason({ session, busy, supported, unfinishedTeam }: ForkContext): string {
    if (!session) return labels.missingSource;
    if (!supported) return labels.unsupported;
    if (session.teamManaged) return labels.managed;
    if (unfinishedTeam) return labels.unfinishedTeam;
    if (busy || session.status === 'running') return labels.busy;
    if (session.status !== 'completed') return labels.incomplete;

    return '';
}

export function forkAvailability(context: ForkContext): ForkAvailability {
    const { session, messages, busy, supported } = context;
    const reason = unavailableReason(context);
    const boundaries = reason ? new Map<string, number>() : completedBoundaries(messages);
    const last = messages[messages.length - 1];
    const complete = !!last && boundaries.get(last.id) === messages.length;

    return {
        present: !!session,
        canBranch: supported && !!session && !session.teamManaged,
        boundaries,
        branchReason: reason,
        duplicateReason: reason || (complete ? '' : labels.duplicateUnavailable),
        canCopy: !busy && session?.status !== 'running' && messages.some(message => message.content.trim()),
    };
}

export function forkPreview(context: ForkContext, boundary?: string): ForkPreview {
    const { session, messages } = context;
    const state = forkAvailability(context);
    const reason = boundary ? state.branchReason : state.duplicateReason;
    if (reason || !session) throw new Error(reason || labels.missingSource);

    const selected = boundary ? messages.find(message => message.id === boundary) : messages[messages.length - 1];
    const end = selected && state.boundaries.get(selected.id);
    if (end === undefined) throw new Error(labels.invalidBoundary);

    return {
        input: { sessionId: session.id, ...(boundary ? { throughMessageId: boundary } : {}) },
        sourceTitle: session.title,
        sourceUpdatedAt: session.updatedAt,
        mode: boundary ? 'branch' : 'duplicate',
        boundaryRole: boundary ? selected?.role : undefined,
        messages: messages.slice(0, end),
    };
}

export function revalidateFork(context: ForkContext, previous: ForkPreview): void {
    const current = forkPreview(context, previous.input.throughMessageId);
    if (current.input.sessionId !== previous.input.sessionId || current.sourceUpdatedAt !== previous.sourceUpdatedAt
        || current.messages.length !== previous.messages.length) throw new Error(labels.sourceChanged);
}

export function copyConversation(messages: ChatMessage[], agentName: string): string {
    return messages.filter(message => message.content.trim()).map(message =>
        (message.role === 'user' ? labels.you : agentName) + ':\n' + message.content,
    ).join('\n\n---\n\n');
}
