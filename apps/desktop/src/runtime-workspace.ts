import { type AgentID, type ChatSession } from './runtime-client.js';
import type { ModelOptions } from './runtime-model-picker.js';

export type SplitDirection = 'horizontal' | 'vertical';

export interface ChatTab extends ModelOptions {
    id: string;
    sessionID?: string;
    agentId: AgentID;
    provider: string;
    workingDir: string;
    workspaceId?: string;
    hostId?: string;
    placeholder: boolean;
}

export interface ChatPane {
    id: string;
    tabs: ChatTab[];
    activeTabID: string;
}

interface WorkspaceSnapshot {
    panes: ChatPane[];
    focusedPaneID: string;
    direction: SplitDirection;
    parkedDrafts?: ChatTab[];
}

const STORAGE_KEY = 'clawen.ui.panes.v1';
const DRAFTS_KEY = 'clawen.ui.pane-drafts.v1';
const DRAFT_WRITE_DELAY_MS = 250;
export const MAX_PANES = 3;

function id(prefix: string): string {
    return prefix + '-' + Array.from(crypto.getRandomValues(new Uint32Array(2))).join('-');
}

function newTab(agentId: AgentID, placeholder = true): ChatTab {
    return { id: id('tab'), agentId, provider: '', workingDir: '', placeholder };
}

function sessionTab(session: ChatSession): ChatTab {
    return {
        id: id('tab'),
        sessionID: session.id,
        agentId: session.agentId,
        provider: session.provider,
        model: session.model, effort: session.effort,
        workingDir: session.workingDir,
        workspaceId: session.workspaceId,
        hostId: session.hostId,
        placeholder: false,
    };
}

function newPane(tab: ChatTab): ChatPane {
    return { id: id('pane'), tabs: [tab], activeTabID: tab.id };
}

function readStorage<T>(key: string): T | undefined {
    try {
        return JSON.parse(localStorage.getItem(key) || 'null') ?? undefined;
    } catch {
        return undefined;
    }
}

function writeStorage(key: string, value: unknown): void {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Local persistence is optional; the in-memory workspace stays usable.
    }
}

export class PaneWorkspace {
    panes: ChatPane[] = [];
    focusedPaneID = '';
    direction: SplitDirection = 'horizontal';
    private drafts = new Map<string, string>();
    private parkedDrafts: ChatTab[] = [];
    private draftTimer?: number;
    private draftDirty = false;
    private restored = false;
    private agentIDs = new Set<AgentID>();

    private get defaultAgent(): AgentID {
        return this.agentIDs.values().next().value ?? '';
    }

    setRoster(ids: AgentID[]): void {
        this.agentIDs = new Set(ids);

        for (const pane of this.panes) {
            for (const tab of pane.tabs) {
                if (tab.sessionID || this.agentIDs.has(tab.agentId)) continue;

                tab.agentId = tab.placeholder ? this.defaultAgent : '';
                tab.placeholder = true;
                tab.provider = '';
                tab.model = '';
                tab.effort = '';
                tab.workingDir = '';
                tab.workspaceId = undefined;
            }
        }

        if (this.restored) this.save();
    }

    openAgentCounts(): Map<AgentID, number> {
        const counts = new Map<AgentID, number>();

        for (const pane of this.panes) {
            for (const tab of pane.tabs) {
                if (tab.placeholder || !this.agentIDs.has(tab.agentId)) continue;

                counts.set(tab.agentId, (counts.get(tab.agentId) || 0) + 1);
            }
        }

        return counts;
    }

    markOpen(tab: ChatTab): void {
        if (!tab.placeholder || !this.agentIDs.has(tab.agentId)) return;

        tab.placeholder = false;
        this.save();
    }

    private draftKey(tab: ChatTab): string {
        return tab.sessionID ? 'session:' + tab.sessionID : 'tab:' + tab.id;
    }

    draft(tab: ChatTab): string {
        return this.drafts.get(this.draftKey(tab)) || '';
    }

    setDraft(tab: ChatTab, value: string): void {
        const key = this.draftKey(tab);
        if ((this.drafts.get(key) || '') === value) return;

        if (value) this.drafts.set(key, value);
        else this.drafts.delete(key);

        this.scheduleDraftWrite();
        if (value) this.markOpen(tab);
    }

    private scheduleDraftWrite(): void {
        this.draftDirty = true;
        globalThis.clearTimeout(this.draftTimer);
        this.draftTimer = globalThis.setTimeout(() => this.flushDrafts(), DRAFT_WRITE_DELAY_MS);
    }

    flushDrafts(): void {
        globalThis.clearTimeout(this.draftTimer);
        this.draftTimer = undefined;
        if (!this.draftDirty) return;

        writeStorage(DRAFTS_KEY, Object.fromEntries(this.drafts));
        this.draftDirty = false;
    }

    attachSession(tab: ChatTab, session: ChatSession): void {
        const draft = this.draft(tab);
        if (this.drafts.delete(this.draftKey(tab))) this.scheduleDraftWrite();
        Object.assign(tab, {
            sessionID: session.id,
            agentId: session.agentId,
            provider: session.provider,
            model: session.model, effort: session.effort,
            workingDir: session.workingDir,
            workspaceId: session.workspaceId,
            hostId: session.hostId,
            placeholder: false,
        });
        this.setDraft(tab, draft);
        this.save();
    }

    restore(sessions: ChatSession[]): void {
        if (this.restored) return;

        this.restored = true;
        const storedDrafts = readStorage<Record<string, unknown>>(DRAFTS_KEY) || {};
        this.drafts = new Map(Object.entries(storedDrafts).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
        ));

        const saved = readStorage<WorkspaceSnapshot>(STORAGE_KEY);
        const known = new Map(sessions.map(session => [session.id, session]));
        const seenSessions = new Set<string>();
        const seenTabs = new Set<string>();
        const seenPanes = new Set<string>();

        if (saved && Array.isArray(saved.panes)) {
            const restored: ChatPane[] = [];

            for (const pane of saved.panes.slice(0, MAX_PANES)) {
                if (!pane || typeof pane.id !== 'string' || !pane.id || !Array.isArray(pane.tabs) || seenPanes.has(pane.id)) continue;

                const tabs: ChatTab[] = [];
                for (const tab of pane.tabs) {
                    if (typeof tab?.id !== 'string' || !tab.id || seenTabs.has(tab.id) || (tab.agentId !== '' && !this.agentIDs.has(tab.agentId))) continue;

                    if (tab.sessionID) {
                        const session = known.get(tab.sessionID);
                        if (!session || seenSessions.has(session.id)) continue;

                        tabs.push({ ...sessionTab(session), id: tab.id });
                        seenSessions.add(session.id);
                    } else {
                        // A new session must obtain explicit native directory approval again.
                        const explicit = tab.placeholder === false || Boolean(this.drafts.get('tab:' + tab.id));
                        tabs.push({
                            ...newTab(this.agentIDs.has(tab.agentId) ? tab.agentId : this.defaultAgent, !explicit),
                            id: tab.id, provider: typeof tab.provider === 'string' ? tab.provider : '',
                            hostId: typeof tab.hostId === 'string' && tab.hostId ? tab.hostId : undefined,
                            model: typeof tab.model === 'string' ? tab.model : '',
                            effort: typeof tab.effort === 'string' ? tab.effort : '',
                        });
                    }

                    seenTabs.add(tab.id);
                }

                if (!tabs.length) continue;

                restored.push({
                    id: pane.id,
                    tabs,
                    activeTabID: tabs.some(tab => tab.id === pane.activeTabID) ? pane.activeTabID : tabs[0].id,
                });
                seenPanes.add(pane.id);
            }

            if (restored.length || saved.panes.length === 0) {
                this.parkedDrafts = this.restoreParkedDrafts(saved.parkedDrafts, seenTabs);
                this.panes = restored;
                this.focusedPaneID = restored.some(pane => pane.id === saved.focusedPaneID)
                    ? saved.focusedPaneID : restored[0]?.id ?? '';
                this.direction = saved.direction === 'vertical' ? 'vertical' : 'horizontal';
                this.save();
                return;
            }
        }

        const first = sessions.find(session => !session.teamManaged);
        this.panes = [newPane(first ? sessionTab(first) : newTab(this.defaultAgent))];
        this.focusedPaneID = this.panes[0].id;
        this.save();
    }

    private restoreParkedDrafts(saved: ChatTab[] | undefined, seen: Set<string>): ChatTab[] {
        if (!Array.isArray(saved)) return [];

        const restored: ChatTab[] = [];
        for (const tab of saved) {
            if (!tab || typeof tab.id !== 'string' || !tab.id || seen.has(tab.id)
                || tab.sessionID || !this.agentIDs.has(tab.agentId) || !this.drafts.has('tab:' + tab.id)) continue;

            restored.push({
                ...newTab(tab.agentId, false),
                id: tab.id,
                provider: typeof tab.provider === 'string' ? tab.provider : '',
                hostId: typeof tab.hostId === 'string' && tab.hostId ? tab.hostId : undefined,
                model: typeof tab.model === 'string' ? tab.model : '',
                effort: typeof tab.effort === 'string' ? tab.effort : '',
            });
            seen.add(tab.id);
        }
        return restored;
    }

    closedDrafts(): readonly ChatTab[] {
        return this.parkedDrafts;
    }

    reopenDraft(tabID: string, target = this.focused()): ChatPane | undefined {
        const index = this.parkedDrafts.findIndex(tab => tab.id === tabID);
        if (index < 0) return;

        const [tab] = this.parkedDrafts.splice(index, 1);
        return this.insertTab(tab, target, !!target && this.active(target).placeholder);
    }

    private parkDraft(tab: ChatTab): void {
        if (tab.sessionID || !this.draft(tab)) return;

        this.parkedDrafts.push(tab);
    }

    focused(): ChatPane | undefined {
        return this.panes.find(pane => pane.id === this.focusedPaneID) || this.panes[0];
    }

    active(): ChatTab | undefined;
    active(pane: ChatPane): ChatTab;
    active(pane = this.focused()): ChatTab | undefined {
        return pane?.tabs.find(tab => tab.id === pane.activeTabID) || pane?.tabs[0];
    }

    focus(pane: ChatPane): void {
        if (this.focusedPaneID === pane.id) return;

        this.focusedPaneID = pane.id;
        this.save();
    }

    pane(id: string): ChatPane | undefined {
        return this.panes.find(pane => pane.id === id);
    }

    visibleSession(sessionID: string): ChatPane | undefined {
        return this.panes.find(pane => this.active(pane).sessionID === sessionID);
    }

    openSession(session: ChatSession, target = this.focused()): ChatPane {
        for (const pane of this.panes) {
            const open = pane.tabs.find(tab => tab.sessionID === session.id);
            if (!open) continue;

            this.activate(pane, open.id);
            return pane;
        }

        return this.insertTab(sessionTab(session), target, true);
    }

    openNew(agentId: AgentID = this.active()?.agentId ?? this.defaultAgent, target = this.focused()): ChatPane {
        return this.insertTab(newTab(agentId, false), target, false);
    }

    private insertTab(tab: ChatTab, target: ChatPane | undefined, replacePristine: boolean): ChatPane {
        if (!target) {
            const pane = newPane(tab);
            this.panes.push(pane);
            this.focus(pane);
            return pane;
        }

        const previous = this.active(target);
        if (replacePristine && !previous.sessionID && !this.draft(previous) && !previous.workingDir) {
            target.tabs[target.tabs.indexOf(previous)] = tab;
        } else {
            target.tabs.push(tab);
        }

        this.activate(target, tab.id);
        return target;
    }

    activate(pane: ChatPane, tabID: string): void {
        if (!pane.tabs.some(tab => tab.id === tabID)) return;

        pane.activeTabID = tabID;
        this.focusedPaneID = pane.id;
        this.save();
    }

    closeTab(pane: ChatPane, tabID: string): void {
        const index = pane.tabs.findIndex(tab => tab.id === tabID);
        if (index < 0) return;

        const [closed] = pane.tabs.splice(index, 1);
        this.parkDraft(closed);

        if (!pane.tabs.length) {
            this.closePane(pane);
            return;
        }

        if (pane.activeTabID === tabID) pane.activeTabID = pane.tabs[Math.min(index, pane.tabs.length - 1)].id;
        this.save();
    }

    split(direction: SplitDirection): ChatPane {
        this.direction = direction;
        const focused = this.focused();
        if (this.panes.length > 1 && focused) {
            this.save();
            return focused;
        }

        return this.addPane();
    }

    addPane(): ChatPane {
        const focused = this.focused();
        if (this.panes.length >= MAX_PANES && focused) return focused;

        const pane = newPane(newTab(this.active()?.agentId ?? this.defaultAgent));
        this.panes.push(pane);
        this.focus(pane);
        return pane;
    }

    closePane(pane: ChatPane): void {
        for (const tab of pane.tabs) {
            this.parkDraft(tab);
        }

        this.panes = this.panes.filter(item => item.id !== pane.id);
        this.focusedPaneID = this.focused()?.id ?? '';
        this.save();
    }

    save(): void {
        this.flushDrafts();
        const snapshot: WorkspaceSnapshot = {
            panes: this.panes.map(pane => ({
                ...pane,
                tabs: pane.tabs.map(tab => ({ ...tab, workingDir: tab.sessionID ? tab.workingDir : '' })),
            })),
            focusedPaneID: this.focusedPaneID,
            direction: this.direction,
            parkedDrafts: this.parkedDrafts.map(tab => ({ ...tab, workingDir: '', workspaceId: undefined })),
        };
        writeStorage(STORAGE_KEY, snapshot);
    }
}
