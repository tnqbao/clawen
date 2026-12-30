import { translate } from './i18n.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import type { HistorySearchHit } from './project-history-search.js';

export interface ContextRef { kind: 'memory' | 'message'; id: string; revision: string; query?: string; }
export interface ContextSelection { projectId: string; ref: ContextRef; title: string; body: string; }
export interface ProjectMemory { id: string; projectId: string; title: string; body: string; sourceMessageId?: string; sourceSessionId?: string; sourceTitle?: string; revision: number; }
export interface ProjectMemoryInput { id?: string; projectId: string; title: string; body: string; revision: number; sourceMessageId?: string; sourceRevision?: string; }
export interface ContextCacheStats { hits: number; misses: number; entries: number; }
export interface MemoryBinding {
    ListProjectMemory(projectId: string): Promise<ProjectMemory[]>;
    SaveProjectMemory(input: ProjectMemoryInput): Promise<ProjectMemory>;
    DeleteProjectMemory(projectId: string, id: string, revision: number): Promise<void>;
    ContextCacheStats?(): Promise<ContextCacheStats>;
}

export function showProjectMemory(project: { id: string; name: string }, api: MemoryBinding,
    openSource: (note: ProjectMemory) => void, attach: (selection: ContextSelection) => boolean, seed?: HistorySearchHit): void {
    const dialog = node('dialog', 'chat-fork-dialog project-history-dialog project-memory-dialog');
    const heading = translate('project_memory_title');
    dialog.setAttribute('aria-label', heading);
    const description = node('p', 'project-history-notice', translate('project_memory_scope'));
    const cache = node('p', 'project-history-notice');
    const notice = node('p', 'project-history-notice');
    notice.setAttribute('role', 'status');
    const list = node('div', 'project-history-results');
    const form = node('form', 'project-memory-form');
    const title = node('input'); title.placeholder = translate('project_memory_note_title'); title.setAttribute('aria-label', title.placeholder);
    const body = node('textarea'); body.placeholder = translate('project_memory_body'); body.setAttribute('aria-label', body.placeholder); body.rows = 4;
    const save = button(translate('project_memory_save'), 'fork-dialog-submit'); save.type = 'submit';
    const clear = button(translate('project_memory_new'), 'fork-dialog-cancel');
    const controls = node('div', 'fork-dialog-actions'); controls.append(clear, save);
    form.append(title, body, controls);
    const footer = node('footer', 'fork-dialog-actions');
    const close = button(translate('history_search_close'), 'fork-dialog-cancel'); footer.append(close);
    dialog.append(node('h2', '', heading), node('p', 'fork-source-title', project.name), description, form, notice, list, cache, footer);

    let editing: ProjectMemory | undefined;
    let source = seed;
    let busy = false;
    let refreshId = 0;
    const valid = () => !!title.value.trim() && !!body.value.trim() && new TextEncoder().encode(title.value.trim()).length <= 256 && new TextEncoder().encode(body.value.trim()).length <= 4096;
    const setBusy = (value: boolean) => { busy = value; title.disabled = body.disabled = clear.disabled = value; save.disabled = value || !valid(); };
    const reset = () => { editing = undefined; source = undefined; title.value = ''; body.value = ''; setBusy(false); };
    clear.onclick = reset;
    close.onclick = () => dialog.close();
    title.oninput = body.oninput = () => { save.disabled = busy || !valid(); };
    if (seed) { title.value = (seed.title || translate('history_search_untitled')).slice(0, 80); body.value = seed.excerpt; }
    setBusy(false);

    async function refresh(): Promise<void> {
        const id = ++refreshId;
        try {
            const notes = await api.ListProjectMemory(project.id);
            if (!dialog.open || id !== refreshId) return;
            list.replaceChildren();
            notice.textContent = notes.length ? translate('project_memory_saved_notes') : translate('project_memory_empty');
            for (const note of notes) {
                const card = node('article', 'project-memory-card');
                const provenance = note.sourceMessageId ? translate('project_memory_from_chat') + ' · ' + (note.sourceTitle || '') : translate('project_memory_manual');
                card.append(node('strong', '', note.title), node('small', '', provenance), node('p', '', note.body));
                const actions = node('div', 'project-memory-actions');
                const edit = button(translate('project_memory_edit'));
                edit.onclick = () => { if (busy) return; editing = note; source = undefined; title.value = note.title; body.value = note.body; setBusy(false); title.focus(); };
                const use = button(translate('project_context_attach'));
                use.onclick = () => { if (!busy && attach({projectId:project.id, ref:{kind:'memory',id:note.id,revision:String(note.revision)},title:note.title,body:note.body})) dialog.close(); };
                actions.append(edit, use);
                if (note.sourceSessionId) { const open = button(translate('project_memory_open_source')); open.onclick = () => { dialog.close(); openSource(note); }; actions.append(open); }
                const remove = button(translate('project_memory_delete'));
                remove.onclick = async () => {
                    if (busy) return;
                    if (remove.dataset.confirm !== 'true') { remove.dataset.confirm = 'true'; remove.textContent = translate('project_memory_confirm_delete'); return; }
                    setBusy(true); remove.disabled = true;
                    try { await api.DeleteProjectMemory(project.id, note.id, note.revision); if (editing?.id === note.id) reset(); await refresh(); }
                    catch { notice.textContent = translate('project_memory_error'); }
                    finally { setBusy(false); remove.disabled = false; }
                };
                actions.append(remove); card.append(actions); list.append(card);
            }
            if (api.ContextCacheStats) {
                const stats = await api.ContextCacheStats();
                if (dialog.open && id === refreshId) cache.textContent = translate('project_context_cache_stats').replace('{hits}', String(stats.hits)).replace('{misses}', String(stats.misses)).replace('{entries}', String(stats.entries));
            }
        } catch { if (dialog.open && id === refreshId) notice.textContent = translate('project_memory_error'); }
    }
    form.onsubmit = async event => {
        event.preventDefault(); if (busy || !valid()) return;
        setBusy(true);
        try {
            await api.SaveProjectMemory({projectId:project.id,id:editing?.id,title:title.value.trim(),body:body.value.trim(),revision:editing?.revision || 0,
                sourceMessageId:editing ? undefined : source?.messageId,sourceRevision:editing ? undefined : source?.revision});
            if (dialog.open) { reset(); await refresh(); }
        } catch { if (dialog.open) notice.textContent = translate('project_memory_error'); }
        finally { setBusy(false); }
    };
    dialog.addEventListener('close', () => dialog.remove(), { once:true });
    document.body.append(dialog); dialog.showModal(); title.focus(); void refresh();
}

export function renderContextAttachments(root: HTMLElement, selections: ContextSelection[], destination: string, valid: boolean,
    locked: boolean, remove: (selection: ContextSelection) => void): void {
    const expanded = new Set([...root.querySelectorAll<HTMLDetailsElement>('details[open]')].map(detail => detail.dataset.contextId));
    const existing = new Set([...root.querySelectorAll<HTMLDetailsElement>('details')].map(detail => detail.dataset.contextId));
    root.replaceChildren(); root.hidden = !selections.length;
    if (!selections.length) return;
    for (const selection of selections) {
        const row = node('div', 'context-attachment');
        const details = node('details');
        const id = selection.ref.kind + ':' + selection.ref.id;
        details.dataset.contextId = id;
        details.open = !existing.has(id) || expanded.has(id);
        details.append(node('summary', '', selection.title || translate('history_search_untitled')), node('p', '', selection.body));
        const control = button(translate('project_context_remove'));
        control.disabled = locked; control.onclick = () => remove(selection);
        row.append(details, control); root.append(row);
    }
    root.append(node('small', '', valid ? destination + ' · ' + translate('project_context_one_send') : translate('project_context_direct_required')));
}
