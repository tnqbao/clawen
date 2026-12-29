import { t } from './i18n.js';
import type { ToolAction, ToolCategory } from './runtime-client.js';

export type WorkScreen = 'work-main' | 'work-file' | 'work-browser' | 'work-app' | 'work-windows';

type ToolDisplay = { label: string; screen: WorkScreen };
type ToolMetadata = { labels: readonly [english: string, canonical: string]; screen: WorkScreen };

const defaultLabels = ['Processing request', 'Đang xử lý yêu cầu'] as const;
export const DEFAULT_ACTIVITY_LABEL = defaultLabels[1];

const byAction: Record<Exclude<ToolAction, 'generic'>, ToolMetadata> = {
    'list-files': { labels: ['List files', 'Liệt kê thư mục'], screen: 'work-file' },
    'read-file': { labels: ['Read file', 'Đọc tệp'], screen: 'work-file' },
    'search-code': { labels: ['Search code', 'Tìm mã nguồn'], screen: 'work-main' },
    'git-status': { labels: ['Check Git status', 'Kiểm tra Git'], screen: 'work-main' },
    'git-diff': { labels: ['View changes', 'Xem thay đổi'], screen: 'work-main' },
    'git-log': { labels: ['View Git history', 'Xem lịch sử Git'], screen: 'work-main' },
    test: { labels: ['Run tests', 'Chạy kiểm thử'], screen: 'work-main' },
    build: { labels: ['Build project', 'Build dự án'], screen: 'work-main' },
    terminal: { labels: ['Run command', 'Chạy lệnh'], screen: 'work-main' },
    wait: { labels: ['Wait', 'Chờ'], screen: 'work-main' },
    'edit-file': { labels: ['Edit file', 'Sửa tệp'], screen: 'work-file' },
    'search-web': { labels: ['Search web', 'Tìm trên web'], screen: 'work-browser' },
    browser: { labels: ['Browse web', 'Duyệt web'], screen: 'work-browser' },
    app: { labels: ['Use app', 'Dùng ứng dụng'], screen: 'work-app' },
    mcp: { labels: ['MCP tool', 'Công cụ MCP'], screen: 'work-app' },
};

const byCategory: Record<ToolCategory, ToolMetadata> = {
    command: byAction.terminal,
    file: { labels: ['Work with files', 'Làm việc với tệp'], screen: 'work-file' },
    search: { labels: ['Search', 'Tìm kiếm'], screen: 'work-browser' },
    web: byAction.browser,
    mcp: byAction.mcp,
    tool: { labels: ['Other tool', 'Công cụ khác'], screen: 'work-main' },
};

export function normalizeToolAction(action: unknown): ToolAction | undefined {
    if (action === 'generic') return action;
    if (typeof action === 'string' && Object.hasOwn(byAction, action)) return action as ToolAction;

    return undefined;
}

function metadata(action: unknown, category: ToolCategory): ToolMetadata {
    const safeAction = normalizeToolAction(action);
    if (safeAction && safeAction !== 'generic') return byAction[safeAction];

    return byCategory[category];
}

export function toolActionDisplay(action: unknown, category: ToolCategory): ToolDisplay {
    const { labels, screen } = metadata(action, category);
    return { label: t(...labels), screen };
}

// Office uses a fixed, whitelisted protocol label independent of UI language.
export function officeToolDisplay(action: unknown, category: ToolCategory): ToolDisplay {
    const { labels, screen } = metadata(action, category);
    return { label: labels[1], screen };
}

const canonicalLabels = new Map(
    [...Object.values(byAction), ...Object.values(byCategory)].map(({ labels }) => [labels[1], labels[0]]),
);
canonicalLabels.set(defaultLabels[1], defaultLabels[0]);
canonicalLabels.set('Công cụ', 'Other tool');

export function localizeActivityLabel(canonical?: string): string {
    const english = canonical ? canonicalLabels.get(canonical) : undefined;
    return english && canonical ? t(english, canonical) : t(...defaultLabels);
}

export function toolActionLabel(action: unknown, category: ToolCategory): string {
    return toolActionDisplay(action, category).label;
}

export function toolActionScreen(action: unknown, category: ToolCategory): WorkScreen {
    return toolActionDisplay(action, category).screen;
}
