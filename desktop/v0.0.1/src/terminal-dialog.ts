import { activeTheme, THEME_CHANGE } from './theme.js';

// Keep the real PTY mounted when the user hides or changes workspace layout.
const toolbar = document.getElementById('terminalButton') as HTMLButtonElement;
const rail = document.getElementById('railTerminal') as HTMLButtonElement;
const dock = document.getElementById('terminalDock') as HTMLElement;
const panel = document.getElementById('panel-chat') as HTMLElement;
const chat = document.getElementById('railChat') as HTMLButtonElement;
const frame = document.getElementById('terminalFrame') as HTMLIFrameElement;
const resizeHandle = document.getElementById('terminalResize') as HTMLElement;

const DEFAULT_HEIGHT = 280;
const MIN_HEIGHT = 148;
const CHAT_RESERVE = 148;
const EXPANDED_RESERVE = 84;
let preferredHeight = DEFAULT_HEIGHT;
let expanded = false;
let returnFocus: HTMLElement = toolbar;
let startRequested = false;
let startWorkspaceID = '';

function visible(): boolean {
    return !dock.hidden && !panel.hidden;
}

function maximumHeight(reserve = CHAT_RESERVE): number {
    return Math.max(MIN_HEIGHT, panel.clientHeight - reserve);
}

function sendState(): void {
    if (!frame.hasAttribute('src')) return;

    frame.contentWindow?.postMessage({
        type: 'clawen:terminal-dock-state',
        theme: activeTheme(),
        workspaceID: dock.dataset.workspaceId || '',
        expanded,
        startRequested,
        startWorkspaceID,
        visible: visible() && !document.body.classList.contains('settings-active'),
        embedded: true,
    }, location.origin === "null" ? "*" : location.origin);
}

function syncHeight(): void {
    if (!visible()) return;

    const height = expanded
        ? maximumHeight(EXPANDED_RESERVE)
        : Math.max(MIN_HEIGHT, Math.min(maximumHeight(), preferredHeight));
    dock.style.height = height + 'px';
    resizeHandle.setAttribute('aria-valuemin', String(MIN_HEIGHT));
    resizeHandle.setAttribute('aria-valuemax', String(maximumHeight(expanded ? EXPANDED_RESERVE : CHAT_RESERVE)));
    resizeHandle.setAttribute('aria-valuenow', String(height));
}

function syncToggles(): void {
    for (const control of [toolbar, rail]) {
        control.setAttribute('aria-pressed', String(visible()));
        control.setAttribute('aria-expanded', String(visible()));
    }
}

function openDock(control: HTMLElement): void {
    returnFocus = control;
    if (panel.hidden) chat.click();

    if (!startRequested) {
        startRequested = true;
        startWorkspaceID = dock.dataset.workspaceId || '';
    }
    if (!frame.hasAttribute('src')) frame.src = 'terminal.html';
    dock.hidden = false;
    syncHeight();
    syncToggles();
    sendState();
}

function hideDock(): void {
    dock.hidden = true;
    syncToggles();
    sendState();
    if (returnFocus.getBoundingClientRect().width > 0) returnFocus.focus();
    else if (rail.getBoundingClientRect().width > 0) rail.focus();
}

function toggleDock(control: HTMLElement): void {
    if (visible()) hideDock();
    else openDock(control);
}

toolbar.addEventListener('click', () => toggleDock(toolbar));
rail.addEventListener('click', () => toggleDock(rail));
frame.addEventListener('load', sendState);
new MutationObserver(() => {
    syncHeight();
    syncToggles();
    sendState();
}).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
window.addEventListener(THEME_CHANGE, sendState);
new MutationObserver(sendState).observe(document.body, { attributes: true, attributeFilter: ['class'] });
new MutationObserver(sendState).observe(dock, { attributes: true, attributeFilter: ['data-workspace-id'] });
new ResizeObserver(syncHeight).observe(panel);

window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== location.origin) return;

    if (event.data?.type === 'clawen:terminal-dock-hide') hideDock();
    if (event.data?.type === 'clawen:terminal-dock-expand') {
        expanded = !expanded;
        syncHeight();
        sendState();
    }
    if (event.data?.type === 'clawen:terminal-dock-ready') sendState();
    if (event.data?.type === 'clawen:terminal-lifecycle' &&
        typeof event.data.active === 'boolean' && typeof event.data.busy === 'boolean') {
        // Mirror the mounted iframe lifecycle even while the dock is hidden;
        // app language changes must not tear down an opening/running PTY.
        document.body.dataset.terminalActive = String(event.data.active);
        document.body.dataset.terminalBusy = String(event.data.busy);
    }
});

function setHeight(height: number): void {
    expanded = false;
    preferredHeight = Math.max(MIN_HEIGHT, Math.min(maximumHeight(), height));
    syncHeight();
    sendState();
}

resizeHandle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;

    const originY = event.clientY;
    const originHeight = dock.getBoundingClientRect().height;
    resizeHandle.setPointerCapture(event.pointerId);
    resizeHandle.classList.add('dragging');
    const drag = (move: PointerEvent) => setHeight(originHeight + originY - move.clientY);
    const stop = () => {
        resizeHandle.removeEventListener('pointermove', drag);
        resizeHandle.classList.remove('dragging');
    };
    resizeHandle.addEventListener('pointermove', drag);
    resizeHandle.addEventListener('lostpointercapture', stop, { once: true });
});

resizeHandle.addEventListener('keydown', event => {
    const height = dock.getBoundingClientRect().height;
    const heights: Record<string, number> = {
        ArrowUp: height + 20, ArrowDown: height - 20,
        Home: MIN_HEIGHT, End: maximumHeight(),
    };
    const next = heights[event.key];
    if (next === undefined) return;

    event.preventDefault();
    setHeight(next);
});

export {};
