import { t } from './i18n.js';
import type { LayoutPanel as Panel } from './layout-settings.js';

type Side = 'before' | 'after';

interface PanelSlot {
    panel: Panel;
    side: Side;
}

interface PanelDragOptions {
    panels: Readonly<Record<Panel, HTMLElement>>;
    labels: Readonly<Record<Panel, string>>;
    order(): readonly Panel[];
    move(source: Panel, slot: PanelSlot): void;
}

interface Drag {
    source: Panel;
    handle: HTMLElement;
    pointer: number;
    x: number;
    y: number;
    started: boolean;
}

type Destination = { type: 'slot'; slot: PanelSlot; x: number } | { type: 'detach' };

const START_DISTANCE = 6;
const EDGE_MARGIN = 9;
const INTERACTIVE = 'button, a, input, textarea, select, summary, [role="tab"], [contenteditable], [data-action], .native-window-controls, .pane-layout-menu';

export function placePanel(order: readonly Panel[], source: Panel, { panel, side }: PanelSlot): Panel[] {
    if (source === panel || !order.includes(source) || !order.includes(panel)) return [...order];

    const next = order.filter(key => key !== source);
    next.splice(next.indexOf(panel) + (side === 'after' ? 1 : 0), 0, source);
    return next;
}

function marker(className: string, copy = ''): HTMLDivElement {
    const node = document.createElement('div');
    node.className = className;
    node.textContent = copy;
    node.setAttribute('aria-hidden', 'true');
    node.hidden = true;
    return node;
}

export function mountPanelDrag(workspace: HTMLElement, options: PanelDragOptions): () => void {
    const { panels, labels } = options;
    const line = marker('panel-drop-line');
    const detach = marker('panel-detach-target', t('Drop to open Office in a new window', 'Thả để mở Văn phòng trong cửa sổ riêng'));
    const announcement = document.createElement('div');
    announcement.className = 'panel-drag-announcement';
    announcement.setAttribute('role', 'status');
    workspace.append(line, detach, announcement);

    const paneWorkspace = document.getElementById('paneWorkspace');
    let drag: Drag | undefined;

    function markHeader(panel: Panel, header: HTMLElement | null | undefined): void {
        if (!header) return;

        header.dataset.dragPanel = panel;
        header.setAttribute('role', 'group');
        header.setAttribute('aria-label', labels[panel]);
        header.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight');
        updateHeader(header, panel);
    }

    function mountChatHeaders(): void {
        for (const header of paneWorkspace?.querySelectorAll<HTMLElement>('.pane-tabbar') ?? []) {
            markHeader('chat', header);
        }
    }

    markHeader('conversations', document.getElementById('runtimeRosterControls'));
    markHeader('conversations', document.getElementById('conversationLabel'));
    markHeader('office', panels.office.querySelector<HTMLElement>('.panel-header'));
    markHeader('chat', panels.chat.querySelector<HTMLElement>('.chat-header'));
    if (paneWorkspace) new MutationObserver(mountChatHeaders).observe(paneWorkspace, { childList: true });
    mountChatHeaders();

    function visibleOrder(): Panel[] {
        return options.order().filter(key => !panels[key].hidden);
    }

    function sync(): void {
        workspace.dataset.panelReorder = String(!workspace.classList.contains('workspace-compact') && visibleOrder().length > 1);
        for (const header of workspace.querySelectorAll<HTMLElement>('[data-drag-panel]')) {
            updateHeader(header, header.dataset.dragPanel as Panel);
        }
    }

    function updateHeader(header: HTMLElement, panel: Panel): void {
        header.tabIndex = canReorder() ? 0 : -1;
        if (canDetach(panel)) {
            header.title = t('Drag Office to rearrange or open in a separate window', 'Kéo Văn phòng để đổi vị trí hoặc mở cửa sổ riêng');
        } else if (canReorder()) {
            header.title = t('Drag to move ', 'Kéo để di chuyển ') + labels[panel];
        } else {
            header.removeAttribute('title');
        }
    }

    function canReorder(): boolean {
        return workspace.dataset.panelReorder === 'true';
    }

    function canDetach(panel: Panel): boolean {
        return panel === 'office' && document.documentElement.dataset.officeDetachAvailable === 'true';
    }

    function readHeader(event: Event): HTMLElement | null {
        const target = event.target;
        if (!(target instanceof Element) || target.closest(INTERACTIVE)) return null;
        return target.closest<HTMLElement>('[data-drag-panel]');
    }

    function contains(rect: DOMRect, x: number, y: number): boolean {
        return rect.width > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    }

    function destination(source: Panel, x: number, y: number): Destination | undefined {
        const bounds = workspace.getBoundingClientRect();
        const outOfWindow = x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight;
        if (canDetach(source) && (outOfWindow || contains(detach.getBoundingClientRect(), x, y))) {
            return { type: 'detach' };
        }
        if (!canReorder() || !contains(bounds, x, y)) return;

        const order = options.order();
        const candidates = visibleOrder().filter(key => key !== source)
            .map(panel => ({ panel, rect: panels[panel].getBoundingClientRect() }));
        const distance = (rect: DOMRect) => Math.max(rect.left - x, x - rect.right, 0);
        const closest = candidates.reduce<typeof candidates[number] | undefined>((nearest, item) =>
            !nearest || distance(item.rect) < distance(nearest.rect) ? item : nearest, undefined);
        if (!closest) return;

        const { panel, rect } = closest;
        const side = x < (rect.left + rect.right) / 2 ? 'before' : 'after';
        const slot = { panel, side } as const;
        if (placePanel(order, source, slot).join() === order.join()) return;

        const edge = side === 'before' ? rect.left : rect.right;
        return { type: 'slot', slot, x: Math.max(EDGE_MARGIN, Math.min(bounds.width - EDGE_MARGIN, edge - bounds.left)) };
    }

    function preview(target: Destination | undefined): void {
        line.hidden = target?.type !== 'slot';
        if (target?.type === 'slot') line.style.left = target.x + 'px';
        detach.classList.toggle('panel-detach-target-active', target?.type === 'detach');
    }

    function reset(): void {
        const previous = drag;
        if (!previous) return;

        drag = undefined;
        if (workspace.hasPointerCapture(previous.pointer)) workspace.releasePointerCapture(previous.pointer);
        previous.handle.classList.remove('panel-drag-grabbing');
        workspace.classList.remove('panel-drag-active');
        line.hidden = true;
        detach.hidden = true;
        detach.classList.remove('panel-detach-target-active');
    }

    function move(source: Panel, slot: PanelSlot): void {
        options.move(source, slot);
        const position = visibleOrder().indexOf(source) + 1;
        announcement.textContent = t(
            `${labels[source]} moved to position ${position}.`,
            `Đã chuyển ${labels[source]} sang vị trí ${position}.`,
        );
    }

    workspace.addEventListener('pointerdown', event => {
        // Do not cancel the compatibility mouse events Wails uses for OS dragging.
        if (event.target instanceof Element
            && getComputedStyle(event.target).getPropertyValue('--wails-draggable').trim() === 'drag') return;

        const handle = readHeader(event);
        const source = handle?.dataset.dragPanel as Panel | undefined;
        if (!handle || !source || drag || event.button !== 0 || event.ctrlKey || !event.isPrimary) return;
        if (!canReorder() && !canDetach(source)) return;

        // Capture on the stable workspace, not a tab strip which may be
        // rerendered while an agent updates or a chat gains focus.
        event.preventDefault();
        workspace.setPointerCapture(event.pointerId);
        drag = { source, handle, pointer: event.pointerId, x: event.clientX, y: event.clientY, started: false };
    });

    workspace.addEventListener('pointermove', event => {
        if (!drag || drag.pointer !== event.pointerId) return;
        if (!drag.started && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < START_DISTANCE) return;

        if (!drag.started) {
            drag.started = true;
            drag.handle.classList.add('panel-drag-grabbing');
            workspace.classList.add('panel-drag-active');
            detach.hidden = !canDetach(drag.source);
        }
        preview(destination(drag.source, event.clientX, event.clientY));
    });

    workspace.addEventListener('pointerup', event => {
        if (!drag || drag.pointer !== event.pointerId) return;

        const { source, started } = drag;
        const target = started ? destination(source, event.clientX, event.clientY) : undefined;
        reset();
        if (target?.type === 'slot') move(source, target.slot);
        if (target?.type === 'detach') document.dispatchEvent(new CustomEvent('clawen:detach-office'));
    });

    for (const type of ['pointercancel', 'lostpointercapture'] as const) {
        workspace.addEventListener(type, event => {
            if (drag?.pointer === event.pointerId) reset();
        });
    }

    window.addEventListener('blur', reset);

    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && drag) {
            event.preventDefault();
            reset();
        }
    });

    workspace.addEventListener('keydown', event => {
        const header = readHeader(event);
        const source = header?.dataset.dragPanel as Panel | undefined;
        if (!header || event.target !== header || !source || !canReorder() || !event.altKey
            || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;

        event.preventDefault();
        const visible = visibleOrder();
        const direction = event.key === 'ArrowLeft' ? -1 : 1;
        const panel = visible[visible.indexOf(source) + direction];
        if (panel) move(source, { panel, side: direction < 0 ? 'before' : 'after' });
    });

    return sync;
}
