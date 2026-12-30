import { translate } from './i18n.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';

export interface HistorySearchInput { projectId: string; query: string; }
export interface HistorySearchHit { sessionId: string; messageId: string; title: string; role: 'user' | 'assistant'; excerpt: string; revision?: string; }
export interface HistorySearchResult { hits: HistorySearchHit[]; limited: boolean; }

export function showProjectHistorySearch(project: { id: string; name: string },
    search: (input: HistorySearchInput) => Promise<HistorySearchResult>, open: (hit: HistorySearchHit) => void, attach?: (hit: HistorySearchHit, query: string) => boolean, save?: (hit: HistorySearchHit) => void): void {
    const title = translate('history_search_title');
    const dialog = node('dialog', 'chat-fork-dialog project-history-dialog');
    dialog.setAttribute('aria-label', title);
    const form = node('form', 'project-history-form');
    const input = node('input');
    input.type = 'search';
    input.maxLength = 128;
    input.placeholder = translate('history_search_placeholder');
    input.setAttribute('aria-label', input.placeholder);
    const submit = button(translate('history_search_action'), 'fork-dialog-submit');
    submit.type = 'submit';
    submit.disabled = true;
    const close = button(translate('history_search_close'), 'fork-dialog-cancel');
    const notice = node('p', 'project-history-notice', translate('history_search_scope'));
    notice.setAttribute('role', 'status');
    const results = node('div', 'project-history-results');
    const footer = node('footer', 'fork-dialog-actions');
    footer.append(close);
    form.append(input, submit);
    dialog.append(node('h2', '', title), node('p', 'fork-source-title', project.name), form, notice, results, footer);

    let pending = false;
    input.oninput = () => { submit.disabled = pending || !input.value.trim(); };
    close.onclick = () => dialog.close();
    form.onsubmit = async event => {
        event.preventDefault();
        const query = input.value.trim();
        if (pending || !query) return;
        pending = true;
        input.disabled = submit.disabled = true;
        results.replaceChildren();
        notice.textContent = translate('history_search_loading');
        try {
            const result = await search({ projectId: project.id, query });
            if (!dialog.open) return;
            for (const hit of result.hits || []) {
                const row = button('', 'project-history-result');
                row.append(node('strong', '', hit.title || translate('history_search_untitled')),
                    node('small', '', translate(hit.role === 'user' ? 'history_search_user' : 'history_search_assistant')),
                    node('span', '', hit.excerpt));
                row.onclick = () => { dialog.close(); open(hit); };
                const card = node('div', 'project-history-card'); card.append(row);
                if (hit.revision && (attach || save)) {
                    const actions = node('div', 'project-memory-actions');
                    if (attach) { const use = button(translate('project_context_attach')); use.onclick = () => { if (attach(hit, query)) dialog.close(); }; actions.append(use); }
                    if (save) { const remember = button(translate('project_memory_save_source')); remember.onclick = () => { dialog.close(); save(hit); }; actions.append(remember); }
                    card.append(actions);
                }
                results.append(card);
            }
            notice.textContent = [results.childElementCount ? translate('history_search_results') : translate('history_search_empty'),
                result.limited ? translate('history_search_limited') : ''].filter(Boolean).join(' ');
        } catch {
            if (dialog.open) notice.textContent = translate('history_search_error');
        } finally {
            pending = false;
            input.disabled = false;
            submit.disabled = !input.value.trim();
        }
    };
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
}
