// Agent identity belongs to the runtime. A mascot skin is only visual data.
export const PRESENCE = Object.freeze({ work: 'work', coordinating: 'coordinating', ready: 'ready', leisure: 'leisure', absent: 'absent' });

const SKINS = new Set(['black', 'orange', 'calico', 'cat4', 'cat5', 'cat6']);

const WORK_SCREENS = new Set(['work-main', 'work-file', 'work-browser', 'work-app', 'work-windows', 'work-code', 'work-terminal']);
// Work-like demonstrations have semantic work aliases. Keep their original
// IDs for manual asset preview, but never choose them as runtime leisure.
const WORK_PREVIEW_GAMES = new Set(['game-10', 'game-11', 'game-12']);
export const isEntertainmentKey = key => typeof key === 'string' && /^game-(0[1-9]|1[0-6])$/.test(key) && !WORK_PREVIEW_GAMES.has(key);

export function entertainmentScreen(keys, index) {
    const eligible = keys.filter(isEntertainmentKey);
    return eligible.length ? eligible[Math.abs(index) % eligible.length] : null;
}

const ACTIVITY_LABELS = new Set([
    'Liệt kê thư mục', 'Đọc tệp', 'Tìm mã nguồn', 'Kiểm tra Git',
    'Xem thay đổi', 'Xem lịch sử Git', 'Chạy kiểm thử', 'Build dự án',
    'Chạy lệnh', 'Chờ', 'Sửa tệp', 'Tìm trên web', 'Duyệt web', 'Dùng ứng dụng',
    'Công cụ MCP', 'Làm việc với tệp', 'Tìm kiếm', 'Công cụ', 'Công cụ khác', 'Đang xử lý yêu cầu',
]);

export function desiredPresence(agent, summoned = false) {
    if (agent.assigned === true || agent.status === 'running') return PRESENCE.work;
    if (summoned) return PRESENCE.ready;
    return agent.openChats > 0 ? PRESENCE.leisure : PRESENCE.absent;
}

export function normalizeRoster(value) {
    if (!Array.isArray(value)) return null;

    const seen = new Set();
    const roster = [];

    for (const agent of value) {
        if (!agent || typeof agent.id !== 'string' || !agent.id || seen.has(agent.id)) return null;
        seen.add(agent.id);

        roster.push({
            id: agent.id,
            name: typeof agent.name === 'string' && agent.name.trim() ? agent.name.trim() : 'Agent',
            avatar: SKINS.has(agent.avatar) ? agent.avatar : 'black',
            openChats: Number.isInteger(agent.openChats) ? Math.max(0, agent.openChats) : 0,
            status: typeof agent.status === 'string' ? agent.status : 'idle',
            assigned: agent.assigned === true,
            screenKey: WORK_SCREENS.has(agent.screenKey) ? agent.screenKey : 'work-main',
            activityLabel: ACTIVITY_LABELS.has(agent.activityLabel) ? agent.activityLabel : '',
        });
    }

    return roster;
}

export function reservedDesk(index, templates, rowPitch) {
    const template = templates[index % templates.length];

    return {
        ...template,
        id: index,
        x: templates[index % 2].x,
        y: templates[0].y + Math.floor(index / 2) * rowPitch,
    };
}

// Reserve the occupied workstation rows first. A sparse office can use
// vacant lower/right cells without crossing a desk or shrinking furniture.
export function leisurePlacement(deskCount, centerShift, rightShift) {
    const perimeter = {coffee: [0, 0], run: [0, 0], rest: [0, 0], toilet: [0, 0]};
    if (deskCount <= 2) return { ...perimeter, coffee: [0, 180], run: [rightShift, 0], toilet: [rightShift, -110] };
    if (deskCount <= 4) return { ...perimeter, rest: [centerShift, 40], toilet: [rightShift, 0] };
    return perimeter;
}
