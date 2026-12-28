import { t } from './i18n.js';
import type { ToolAction, ToolCategory } from './runtime-client.js';

export type WorkScreen = 'work-main' | 'work-file' | 'work-browser' | 'work-app' | 'work-windows';

type ToolDisplay = { label: string; screen: WorkScreen };

const byAction: Record<Exclude<ToolAction, 'generic'>, ToolDisplay> = {
    'list-files': { label: t('List files', 'Liệt kê thư mục'), screen: 'work-file' },
    'read-file': { label: t('Read file', 'Đọc tệp'), screen: 'work-file' },
    'search-code': { label: t('Search code', 'Tìm mã nguồn'), screen: 'work-main' },
    'git-status': { label: t('Check Git status', 'Kiểm tra Git'), screen: 'work-main' },
    'git-diff': { label: t('View changes', 'Xem thay đổi'), screen: 'work-main' },
    'git-log': { label: t('View Git history', 'Xem lịch sử Git'), screen: 'work-main' },
    test: { label: t('Run tests', 'Chạy kiểm thử'), screen: 'work-main' },
    build: { label: t('Build project', 'Build dự án'), screen: 'work-main' },
    terminal: { label: t('Run command', 'Chạy lệnh'), screen: 'work-main' },
    'edit-file': { label: t('Edit file', 'Sửa tệp'), screen: 'work-file' },
    'search-web': { label: t('Search web', 'Tìm trên web'), screen: 'work-browser' },
    browser: { label: t('Browse web', 'Duyệt web'), screen: 'work-browser' },
    app: { label: t('Use app', 'Dùng ứng dụng'), screen: 'work-app' },
    mcp: { label: t('MCP tool', 'Công cụ MCP'), screen: 'work-app' },
};

const byCategory: Record<ToolCategory, ToolDisplay> = {
    command: { label: t('Run command', 'Chạy lệnh'), screen: 'work-main' },
    file: { label: t('Work with files', 'Làm việc với tệp'), screen: 'work-file' },
    search: { label: t('Search', 'Tìm kiếm'), screen: 'work-browser' },
    web: { label: t('Browse web', 'Duyệt web'), screen: 'work-browser' },
    mcp: { label: t('MCP tool', 'Công cụ MCP'), screen: 'work-app' },
    tool: { label: t('Tool', 'Công cụ'), screen: 'work-main' },
};

export function normalizeToolAction(action: unknown): ToolAction | undefined {
    if (action === 'generic') return action;
    if (typeof action === 'string' && Object.hasOwn(byAction, action)) return action as ToolAction;

    return undefined;
}

export function toolActionDisplay(action: unknown, category: ToolCategory): ToolDisplay {
    const safeAction = normalizeToolAction(action);
    if (safeAction && safeAction !== 'generic') return byAction[safeAction];

    return byCategory[category];
}

export function toolActionLabel(action: unknown, category: ToolCategory): string {
    return toolActionDisplay(action, category).label;
}

export function toolActionScreen(action: unknown, category: ToolCategory): WorkScreen {
    return toolActionDisplay(action, category).screen;
}
