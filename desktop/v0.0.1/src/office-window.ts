import type { OfficeState, OfficeEvent } from './office-window-client.js';
import { OfficeTeamProjection } from './team-office-state.js';

interface OfficeViewBinding {
    Initial(): Promise<OfficeState>;
    Relay(event: OfficeEvent): Promise<void>;
    Close(): Promise<void>;
}

interface ViewWindow extends Window {
    go?: { main?: { OfficeView?: OfficeViewBinding } };
    runtime?: { EventsOn(name: string, callback: (state: OfficeState) => void): () => void };
}

const view = window as ViewWindow;
const binding = view.go?.main?.OfficeView;
const dock = document.querySelector<HTMLButtonElement>('#dockOffice')!;
const stage = document.querySelector<HTMLElement>('#detachedOffice')!;
const status = document.querySelector<HTMLElement>('#officeWindowStatus')!;
let frame: HTMLIFrameElement | undefined;
let state: OfficeState | undefined;
let rendered: OfficeState | undefined;
let ready = false;
let connecting = false;
const headerTeam = new OfficeTeamProjection();

function post(message: object): void {
    frame?.contentWindow?.postMessage(message, '*');
}

function renderHeader(next: OfficeState): void {
    if (next.team) headerTeam.accept(next.team, false);
    const active = next.agents.filter(agent => agent.status === 'running' || headerTeam.agent(agent.id).running).length;
    const present = next.agents.filter(agent => agent.status === 'running' || agent.openChats > 0 || headerTeam.agent(agent.id).present).length;
    const vietnamese = next.locale === 'vi';

    let label = vietnamese ? 'Chưa có agent' : 'No agents present';
    if (active) label = active + (vietnamese ? ' đang làm việc' : ' working');
    else if (present) label = present + (vietnamese ? ' đang có mặt' : ' present');

    if (status.textContent !== label) {
        status.textContent = label;
        status.title = label;
    }
}

function render(): void {
    if (!ready || !state) return;

    const next = state;
    if (!rendered || JSON.stringify(rendered.agents) !== JSON.stringify(next.agents)) {
        post({ type: 'clawen-runtime-presence', agents: next.agents });
    }

    if (next.team && (!rendered || JSON.stringify(rendered.team) !== JSON.stringify(next.team))) {
        post({ type: 'clawen-team-state', team: next.team, reconcile: !rendered?.team });
    }

    if (!rendered || rendered.selected !== next.selected) {
        post({ type: 'clawen-shell-select', id: next.selected });
    }

    if (!rendered || rendered.theme !== next.theme) {
        document.documentElement.dataset.theme = next.theme;
        post({ type: 'clawen-shell-theme', dark: next.theme !== 'light', mode: next.theme });
    }

    const prior = rendered?.summon;
    if (prior && (prior.id !== next.summon?.id || prior.token !== next.summon?.token)) {
        post({ type: 'clawen-agent-release', ...prior });
    }

    if (next.summon && (prior?.id !== next.summon.id || prior.token !== next.summon.token)) {
        post({ type: 'clawen-agent-summon', ...next.summon });
    }

    rendered = next;
}

function relay(event: OfficeEvent): void {
    void binding?.Relay(event).catch(() => undefined);
}

window.addEventListener('message', event => {
    if (event.source !== frame?.contentWindow || !event.data) return;

    const { type, id, token } = event.data;
    if (type === 'clawen-office-ready' && !connecting) {
        connecting = true;
        void connect();
    }

    if (!ready || typeof id !== 'string') return;

    if (type === 'clawen-office-select') relay({ type: 'select', id });
    if (type === 'clawen-agent-ready' && Number.isSafeInteger(token)) relay({ type: 'arrived', id, token });
});

async function connect(): Promise<void> {
    if (!binding) return;

    try {
        await binding.Relay({ type: 'ready' });
        ready = true;
        post({ type: 'clawen-office-visibility', visible: true });
        render();
    } catch {
        await binding.Close();
    }
}

async function start(): Promise<void> {
    if (!binding || !view.runtime?.EventsOn) return;

    // A state push can arrive while Initial() is in flight. Prefer the latest
    // event instead of replacing it with a preceding bootstrap snapshot.
    view.runtime.EventsOn('clawen:office-window-state', next => {
        state = next;
        renderHeader(next);
        render();
    });

    const initial = await binding.Initial();
    state ??= initial;
    document.documentElement.dataset.theme = state.theme;
    try { localStorage.setItem('clawen.ui.language.v1', state.locale); } catch {}

    const { t } = await import('./i18n.js');
    renderHeader(state);
    frame = document.createElement('iframe');
    frame.src = 'office/index.html';
    frame.title = t('Clawen animated office', 'Văn phòng hoạt họa Clawen');
    stage.replaceChildren(frame);
}

dock.addEventListener('click', () => {
    if (!binding || dock.disabled) return;

    dock.disabled = true;
    void binding.Close().catch(() => { dock.disabled = false; });
});
void start().catch(() => void binding?.Close());
