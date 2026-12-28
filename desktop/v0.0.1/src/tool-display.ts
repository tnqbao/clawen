import type { ToolAction, ToolCategory } from './runtime-client.js';

export type WorkScreen = 'work-main' | 'work-file' | 'work-browser' | 'work-app' | 'work-windows';

type ToolDisplay = { label: string; screen: WorkScreen };

const byAction: Record<Exclude<ToolAction, 'generic'>, ToolDisplay> = {
    'list-files': { label: 'Liệt kê thư mục', screen: 'work-file' },
    'read-file': { label: 'Đọc tệp', screen: 'work-file' },
    'search-code': { label: 'Tìm mã nguồn', screen: 'work-main' },
    'git-status': { label: 'Kiểm tra Git', screen: 'work-main' },
    'git-diff': { label: 'Xem thay đổi', screen: 'work-main' },
    'git-log': { label: 'Xem lịch sử Git', screen: 'work-main' },
    test: { label: 'Chạy kiểm thử', screen: 'work-main' },
    build: { label: 'Build dự án', screen: 'work-main' },
    terminal: { label: 'Chạy lệnh', screen: 'work-main' },
    'edit-file': { label: 'Sửa tệp', screen: 'work-file' },
    'search-web': { label: 'Tìm trên web', screen: 'work-browser' },
    browser: { label: 'Duyệt web', screen: 'work-browser' },
    app: { label: 'Dùng ứng dụng', screen: 'work-app' },
    mcp: { label: 'Công cụ MCP', screen: 'work-app' },
};

const byCategory: Record<ToolCategory, ToolDisplay> = {
    command: { label: 'Chạy lệnh', screen: 'work-main' },
    file: { label: 'Làm việc với tệp', screen: 'work-file' },
    search: { label: 'Tìm kiếm', screen: 'work-browser' },
    web: { label: 'Duyệt web', screen: 'work-browser' },
    mcp: { label: 'Công cụ MCP', screen: 'work-app' },
    tool: { label: 'Công cụ', screen: 'work-main' },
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
