import { forkLabels as labels, forkMessageCount } from './chat-fork-labels.js';
import type { ForkAvailability, ForkPreview } from './chat-fork.js';
import { errorText, type ChatMessage, type ChatSession } from './runtime-client.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PREVIEW_LENGTH = 180;

export interface ConversationMenu {
    root: HTMLDetailsElement;
    duplicate: HTMLButtonElement;
    copy: HTMLButtonElement;
    hint: HTMLElement;
}

function icon(pathData: string): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', pathData);
    svg.append(path);

    return svg;
}

function action(label: string, name: string, path: string): HTMLButtonElement {
    const control = button('', 'pane-layout-option');
    control.dataset.action = name;
    control.append(icon(path), node('span', '', label));

    return control;
}

export function createConversationMenu(): ConversationMenu {
    const root = node('details', 'pane-conversation-menu');
    root.hidden = true;
    const summary = node('summary', 'pane-icon');
    summary.title = labels.actions;
    summary.setAttribute('aria-label', labels.actions);
    summary.append(icon('M4 10h.2M10 10h.2M16 10h.2'));
    const duplicate = action(labels.duplicateAction, 'duplicate-conversation', 'M7 7h10v10H7zM13 4V3H3v10h1');
    const copy = action(labels.copy, 'copy-conversation', 'M5 5h11v12H5zM12 5V3H3v10h2M8 9h5m-5 3h5');
    const hint = node('p', 'chat-fork-unavailable');
    hint.hidden = true;
    const options = node('div', 'pane-layout-options');
    options.append(duplicate, copy, hint);
    root.append(summary, options);

    return { root, duplicate, copy, hint };
}

export function createBranchButton(message: ChatMessage): HTMLButtonElement {
    const control = button('', 'message-branch');
    control.dataset.action = 'branch-message';
    control.dataset.message = message.id;
    control.title = message.role === 'user' ? labels.branchBefore : labels.branchAfter;
    control.setAttribute('aria-label', control.title);
    control.append(icon('M5 2a2 2 0 1 0 0 4 2 2 0 1 0 0-4M5 13a2 2 0 1 0 0 4 2 2 0 1 0 0-4M15 3a2 2 0 1 0 0 4 2 2 0 1 0 0-4M5 6v7m0-3c7 0 10-1 10-3'));
    control.hidden = true;

    return control;
}

export function renderForkControls(menu: ConversationMenu, transcript: HTMLElement, state: ForkAvailability): void {
    menu.root.hidden = !state.present;
    if (!state.present) menu.root.open = false;

    menu.duplicate.disabled = !!state.duplicateReason;
    menu.hint.hidden = !state.duplicateReason;
    menu.hint.textContent = state.duplicateReason;
    menu.copy.disabled = !state.canCopy;
    menu.copy.title = state.canCopy ? labels.copyHint : labels.copyUnavailable;

    for (const control of transcript.querySelectorAll<HTMLButtonElement>('[data-action=branch-message]')) {
        const valid = state.canBranch && state.boundaries.has(control.dataset.message || '');
        control.hidden = !valid;
        control.disabled = !valid;
        control.title = control.disabled ? state.branchReason || labels.invalidBoundary : control.getAttribute('aria-label') || '';
    }
}

export function renderForkOrigin(transcript: HTMLElement, session?: ChatSession): void {
    if (!session?.forkMode) return;

    const type = session.forkMode === 'branch' ? labels.branchedChat : labels.duplicatedChat;
    const context = session.forkContextTruncated ? labels.recentContext : labels.independent;
    transcript.querySelector('.transcript-inner')?.prepend(node('p', 'fork-origin', type + ' · ' + context));
}

function previewDetail(preview: ForkPreview): string {
    if (preview.mode === 'duplicate') return labels.duplicateDetail;

    return preview.boundaryRole === 'user' ? labels.beforeDetail : labels.afterDetail;
}

function previewSample(messages: ChatMessage[]): string {
    const last = messages[messages.length - 1];
    if (!last) return labels.emptyChat;

    return last.content.replace(/\s+/g, ' ').slice(0, PREVIEW_LENGTH) || labels.emptyResponse;
}

export function showForkDialog(preview: ForkPreview, confirm: () => Promise<void>): void {
    const label = preview.mode === 'branch' ? labels.branch : labels.duplicate;
    const dialog = node('dialog', 'chat-fork-dialog');
    dialog.setAttribute('aria-label', label);

    const summary = node('div', 'fork-dialog-preview');
    summary.append(node('strong', '', forkMessageCount(preview.messages.length)),
        node('p', 'fork-dialog-sample', previewSample(preview.messages)));
    const scope = preview.messages.length ? labels.contextScope : labels.emptyScope;
    const notice = node('p', 'fork-dialog-error');
    notice.setAttribute('role', 'alert');
    notice.hidden = true;

    const cancel = button(labels.cancel, 'fork-dialog-cancel');
    const submit = button(label, 'fork-dialog-submit');
    const actions = node('footer', 'fork-dialog-actions');
    actions.append(cancel, submit);
    dialog.append(node('h2', '', label), node('p', 'fork-source-title', preview.sourceTitle),
        node('p', 'fork-dialog-detail', previewDetail(preview)), summary, node('p', 'fork-dialog-detail', scope), notice, actions);

    const setBusy = (busy: boolean) => {
        cancel.disabled = submit.disabled = busy;
        submit.textContent = busy ? labels.creating : label;
    };

    cancel.onclick = () => dialog.close();
    dialog.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault(); });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    submit.onclick = async () => {
        if (submit.disabled) return;

        setBusy(true);
        notice.hidden = true;
        try {
            await confirm();
            dialog.close();
        } catch (error) {
            notice.textContent = errorText(error);
            notice.hidden = false;
            setBusy(false);
        }
    };

    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
}
