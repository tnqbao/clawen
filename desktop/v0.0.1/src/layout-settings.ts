import { t } from './i18n.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';

export type LayoutPanel = 'conversations' | 'office' | 'chat';

export interface LayoutSettingsSnapshot {
    order: LayoutPanel[];
    visible: Record<LayoutPanel, boolean>;
}

export interface LayoutSettingsController {
    snapshot(): LayoutSettingsSnapshot;
    setVisible(panel: LayoutPanel, visible: boolean): void;
    move(panel: LayoutPanel, delta: -1 | 1): void;
    reset(): void;
}

export function mountLayoutSettings(host: HTMLElement, controller: LayoutSettingsController): void {
    const labels = {
        title: t('Workspace layout', 'Bố cục không gian làm việc'),
        visibility: t('Show', 'Hiện'),
        left: t('Move left', 'Sang trái'),
        right: t('Move right', 'Sang phải'),
        description: t('Reorder or hide panels as you prefer. Narrow windows collapse the layout automatically.', 'Sắp xếp hoặc ẩn các khung theo ý muốn. Cửa sổ hẹp tự thu gọn bố cục.'),
        resetTitle: t('Default layout', 'Bố cục mặc định'),
        resetHint: t('Restore panel positions and sizes without deleting conversations.', 'Khôi phục vị trí và kích thước các khung, không xóa hội thoại.'),
        reset: t('Reset', 'Đặt lại'),
    };
    const panelNames: Record<LayoutPanel, string> = {
        conversations: t('Conversations', 'Hội thoại'),
        chat: t('AI Chat', 'Chat AI'),
        office: t('Office', 'Văn phòng'),
    };

    const group = node('section', 'settings-group settings-layout');
    const list = node('div', 'settings-row-list');
    list.dataset.layoutSettings = 'true';
    group.append(node('h2', 'settings-group-title', labels.title), node('p', 'settings-layout-help', labels.description), list);
    host.append(group);

    function render(focus?: string): void {
        const { order, visible } = controller.snapshot();
        const visibleCount = order.filter(panel => visible[panel]).length;
        const rows = order.map((panel, index) => {
            const row = node('div', 'settings-row settings-layout-row');
            row.dataset.layoutPanel = panel;
            const copy = node('div', 'settings-row-copy');
            copy.append(node('strong', '', panelNames[panel]));

            const controls = node('div', 'settings-layout-controls');
            const toggleLabel = node('label', 'settings-layout-toggle');
            toggleLabel.append(node('span', '', labels.visibility));
            const toggle = node('input');
            toggle.type = 'checkbox';
            toggle.dataset.show = panel;
            toggle.dataset.focusKey = panel + '-visible';
            toggle.checked = visible[panel];
            toggle.disabled = visible[panel] && visibleCount === 1;
            toggle.setAttribute('aria-label', labels.visibility + ' ' + panelNames[panel]);
            toggle.addEventListener('change', () => {
                controller.setVisible(panel, toggle.checked);
                render(toggle.dataset.focusKey);
            });
            toggleLabel.append(toggle);
            controls.append(toggleLabel);

            for (const delta of [-1, 1] as const) {
                const direction = delta === -1 ? labels.left : labels.right;
                const move = button(delta === -1 ? '←' : '→', 'settings-layout-move');
                move.dataset.move = panel;
                move.dataset.delta = String(delta);
                move.dataset.focusKey = panel + '-' + delta;
                move.title = panelNames[panel] + ': ' + direction;
                move.setAttribute('aria-label', move.title);
                move.disabled = index + delta < 0 || index + delta >= order.length;
                move.addEventListener('click', () => {
                    controller.move(panel, delta);
                    render(move.dataset.focusKey);
                });
                controls.append(move);
            }

            row.append(copy, controls);
            return row;
        });

        const resetRow = node('div', 'settings-row');
        const resetCopy = node('div', 'settings-row-copy');
        resetCopy.append(node('strong', '', labels.resetTitle), node('small', '', labels.resetHint));
        const reset = button(labels.reset);
        reset.id = 'resetLayout';
        reset.dataset.focusKey = 'reset';
        reset.addEventListener('click', () => {
            controller.reset();
            render('reset');
        });
        resetRow.append(resetCopy, reset);
        list.replaceChildren(...rows, resetRow);

        if (focus) list.querySelector<HTMLElement>('[data-focus-key="' + CSS.escape(focus) + '"]')?.focus();
    }

    render();
}
