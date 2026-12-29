import { APP_VERSION } from './version.js';
import { createBranchButton } from './chat-fork-view.js';
import { t, locale } from './i18n.js';
import { AGENT_IDS, errorText, type AgentIdentity, type ChatMessage, type ChatSession, type Provider, type RunStatus, type ToolActivity, type ToolStatus } from './runtime-client.js';
import { renderMarkdown } from './runtime-markdown.js';
import { renderTeamInput } from './team-transcript.js';
import { copyText } from './runtime-code.js';
import { projectSidebar, type ProjectChatGroup } from './runtime-projects-view.js';
import type { StoredProject, StoredWorkspace } from './roster-client.js';
import { chatToolLabel } from './tool-display.js';
import { groupToolActivity } from './runtime-tools.js';
import { usageLabel } from './token-usage.js';

export const element = <T extends HTMLElement = HTMLElement>(id: string): T =>
    document.getElementById(id) as T;

const statusLabels: Record<RunStatus, string> = {
    idle: t('Ready', 'Sẵn sàng'),
    running: t('Running', 'Đang chạy'),
    completed: t('Completed', 'Hoàn thành'),
    failed: t('Failed', 'Có lỗi'),
    cancelled: t('Cancelled', 'Đã hủy'),
    interrupted: t('Interrupted', 'Bị gián đoạn'),
};

export function statusLabel(status: RunStatus): string {
    return statusLabels[status];
}

export function projectName(path: string): string {
    return path.split(/[\\/]/).filter(Boolean).pop() || path || t('Workspace', 'Thư mục làm việc');
}

export function timeLabel(value: string): string {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';

    const today = new Date().toDateString() === date.toDateString();
    return date.toLocaleString(locale() === 'vi' ? 'vi-VN' : 'en-US', today
        ? { hour: '2-digit', minute: '2-digit' }
        : { day: '2-digit', month: '2-digit' });
}

function elapsedTime(start: string, end?: string): string {
    const from = Date.parse(start);
    const until = end ? Date.parse(end) : Date.now();
    if (!Number.isFinite(from) || !Number.isFinite(until) || until < from) return '';

    const seconds = Math.floor((until - from) / 1000);
    return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + t('m ', 'p ') + (seconds % 60) + 's';
}

function progressLabel(message: ChatMessage, drafting = false): string {
    const elapsed = elapsedTime(message.createdAt, message.status === 'running' ? undefined : message.updatedAt);
    if (message.status === 'running') {
        const working = elapsed ? t('Working for ' + elapsed, 'Đang làm việc ' + elapsed) : t('Working', 'Đang làm việc');
        return drafting ? t('Drafting response', 'Đang soạn phản hồi') + ' · ' + working : working;
    }
    if (message.status === 'completed' && elapsed) return t('Worked for ' + elapsed, 'Đã làm việc ' + elapsed);
    return statusLabel(message.status) + (elapsed ? ' · ' + elapsed : '');
}

const copyGlyph = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="6" y="6" width="10" height="10" rx="1.5"/><path d="M4 13H3V3h10v1"/></svg>';
const checkGlyph = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg>';
const infoGlyph = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M10 9v5M10 6v.5"/></svg>';

function copyButton(label: string, text: string, className: string, compact = false): HTMLButtonElement {
    const button = create('button', className);
    button.type = 'button';
    const display = (caption: string, copied = false) => {
        button.title = caption;
        button.setAttribute('aria-label', caption);
        if (compact) button.innerHTML = copied ? checkGlyph : copyGlyph;
        else button.textContent = caption;
    };
    display(label);
    button.addEventListener('click', async () => {
        button.disabled = true;
        const copied = await copyText(text);
        display(copied ? t('Copied', 'Đã sao chép') : t('Copy failed', 'Không thể sao chép'), copied);
        window.setTimeout(() => {
            button.disabled = false;
            display(label);
        }, 1400);
    });
    return button;
}

function responseInfo(message: ChatMessage, open: boolean): { trigger: HTMLButtonElement; panel: HTMLElement } {
    const label = t('Response info', 'Thông tin phản hồi');
    const trigger = create('button', 'response-icon runtime-response-info');
    trigger.type = 'button';
    trigger.dataset.messageInfo = message.id;
    trigger.title = label;
    trigger.setAttribute('aria-label', label);
    trigger.innerHTML = infoGlyph;
    const panel = create('div', 'response-info-panel');
    panel.append(create('strong', '', label));
    const fields = create('dl', 'response-info-fields');
    const field = (key: string, value: string) => {
        if (value) fields.append(create('dt', '', key), create('dd', '', value));
    };
    field(t('Model', 'Model'), message.model || t('Provider default', 'Mặc định provider'));
    field(t('Reasoning', 'Suy luận'), message.effort || '');
    field(t('Time worked', 'Thời gian làm'), elapsedTime(message.createdAt, message.updatedAt));
    const date = new Date(message.createdAt);
    if (Number.isFinite(date.getTime())) field(t('Started', 'Bắt đầu'), date.toLocaleString(locale() === 'vi' ? 'vi-VN' : 'en-US'));
    field(t('Token usage', 'Token đã dùng'), usageLabel(message.tokenUsage) || t('Not reported', 'Provider chưa báo'));
    panel.append(fields);
    const toggle = (expanded: boolean) => {
        panel.hidden = !expanded;
        trigger.setAttribute('aria-expanded', String(expanded));
    };
    toggle(open);
    trigger.addEventListener('click', () => toggle(panel.hidden));
    trigger.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !panel.hidden) {
            event.stopPropagation();
            toggle(false);
        }
    });
    return { trigger, panel };
}

export function create<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className = '',
    text = '',
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

export function avatar(agent: AgentIdentity, className = ''): HTMLImageElement {
    const image = create('img', className);
    const skin = agent.avatar || agent.id;
    if (AGENT_IDS.some(id => id === skin)) image.src = 'avatars/' + skin + '.png';
    else image.hidden = true;
    image.alt = '';
    return image;
}

export function statusDot(status: RunStatus): HTMLElement {
    const dot = create('span', 'session-dot status-' + status);
    dot.title = statusLabel(status);
    dot.setAttribute('aria-label', statusLabel(status));
    return dot;
}

export function actionButton(action: string, label: string, className = ''): HTMLButtonElement {
    const button = create('button', className, label);
    button.type = 'button';
    button.dataset.action = action;
    return button;
}

function sessionRow(session: ChatSession, selected: string, openSessions: Set<string>, agent?: AgentIdentity): HTMLElement {
    const row = create('button', 'agent-session-row');
    row.type = 'button';
    row.dataset.session = session.id;
    row.classList.toggle('selected', session.id === selected);
    row.classList.toggle('session-open', openSessions.has(session.id));
    row.setAttribute('aria-current', String(session.id === selected));
    row.title = [
        session.title,
        session.personal ? t('Personal', 'Cá nhân') : projectName(session.workingDir),
        statusLabel(session.status),
        openSessions.has(session.id) ? t('Open in workspace', 'Đang mở trong workspace') : '',
        t('Shift + click to open side by side', 'Shift + click để mở cạnh nhau'),
    ].filter(Boolean).join(' · ');

    const info = create('span', 'agent-session-info');
    info.append(create('strong', '', session.title || t('New chat', 'Hội thoại mới')));
    if (agent) {
        info.append(create('small', '', [agent.name, projectName(session.workingDir)].filter(Boolean).join(' · ')));
        row.append(avatar(agent, 'team-chat-avatar'));
    } else if (session.personal) info.append(create('small', '', t('Personal', 'Cá nhân')));
    else if (session.workingDir) info.append(create('small', '', projectName(session.workingDir)));

    row.append(statusDot(session.status), info, create('time', '', timeLabel(session.updatedAt)));
    return row;
}

export interface SidebarDraft {
    id: string;
    agentId: string;
    title: string;
    selected: boolean;
    team?: boolean;
    projectId?: string;
}

function draftRow(draft: SidebarDraft, agent?: AgentIdentity): HTMLElement {
    const row = create('button', 'agent-session-row agent-draft-row' + (draft.selected ? ' selected' : ''));
    row.type = 'button';
    row.dataset.draftTab = draft.id;
    row.setAttribute('aria-current', String(draft.selected));
    const info = create('span', 'agent-session-info');
    info.append(create('strong', '', draft.title || t('New chat', 'Hội thoại mới')));
    if (agent) {
        row.append(avatar(agent, 'team-chat-avatar'));
        info.append(create('small', '', agent.name));
    }
    row.append(create('span', 'draft-dot'), info, create('small', 'agent-draft-label', t('Draft', 'Bản nháp')));
    return row;
}

interface ProjectConversations extends ProjectChatGroup {
    managed: {session: ChatSession; agent?: AgentIdentity}[];
    matchesProject: boolean;
}

function projectChatGroups(
    agents: AgentIdentity[], sessions: ChatSession[], drafts: SidebarDraft[], projects: StoredProject[],
    workspaces: StoredWorkspace[], selected: string, openSessions: Set<string>, selectedWorkspace: string,
    query: string, expandedActivity: ReadonlyMap<string, string | undefined>,
): ProjectChatGroup[] {
    const identities = new Map(agents.map(agent => [agent.id, agent]));
    const workspaceMap = new Map(workspaces.map(workspace => [workspace.id, workspace]));
    const roots = new Map<string, StoredWorkspace>();
    const groups = new Map<string, ProjectConversations>();
    const names = new Map(projects.map(project => [project.id, project]));
    for (const workspace of workspaces) {
        if (!workspace.projectId) continue;
        if (!roots.has(workspace.projectId) || workspace.path === names.get(workspace.projectId)?.rootDir) roots.set(workspace.projectId, workspace);
    }
    const groupFor = (id: string): ProjectConversations => {
        const existing = groups.get(id);
        if (existing) return existing;
        const project = names.get(id);
        const name = project?.name || (id ? t('Unavailable project', 'Dự án không khả dụng') : t('Project setup', 'Thiết lập dự án'));
        const group = {
            id, name, path: project?.rootDir || '', workspaceId: roots.get(id)?.id,
            children: [], managed: [], active: Boolean(id && workspaceMap.get(selectedWorkspace)?.projectId === id),
            latest: '', matchesProject: !query || [name, project?.rootDir].join(' ').toLocaleLowerCase().includes(query),
        } as ProjectConversations;
        groups.set(id, group);
        return group;
    };
    for (const project of projects) groupFor(project.id);
    const matches = (agentId: string, ...parts: string[]) => !query
        || [identities.get(agentId)?.name, ...parts].join(' ').toLocaleLowerCase().includes(query);

    for (const draft of drafts) {
        if (!draft.projectId && !draft.team) continue;
        const group = groupFor(draft.projectId || '');
        if (!group.matchesProject && !matches(draft.agentId, draft.title)) continue;
        group.active ||= draft.selected;
        group.children.push(draftRow(draft, identities.get(draft.agentId)));
    }
    for (const session of sessions) {
        const projectId = session.projectId || workspaceMap.get(session.workspaceId || '')?.projectId || '';
        if (!projectId && !session.teamManaged && !session.teamSource) continue;
        const group = groupFor(projectId);
        if (!group.matchesProject && !matches(session.agentId, session.title, session.workingDir, session.provider)) continue;
        group.active ||= session.id === selected;
        group.latest = session.updatedAt > group.latest ? session.updatedAt : group.latest;
        const agent = identities.get(session.agentId);
        if (session.teamManaged) group.managed.push({session, agent});
        else group.children.push(sessionRow(session, selected, openSessions, agent));
    }
    for (const group of groups.values()) {
        const internal = group.managed;
        if (!internal.length) continue;
        const details = create('details', 'agent-team-history');
        details.dataset.teamHistory = group.id;
        const preference = expandedActivity.get(group.id);
        if (preference !== undefined) details.dataset.userExpanded = preference;
        details.open = !!query || internal.some(({session}) => session.id === selected) || preference === 'true';
        const summary = create('summary', 'agent-team-summary', t('Agent activity', 'Hoạt động agent'));
        summary.append(create('span', 'agent-team-count', String(internal.length)));
        summary.addEventListener('click', () => details.dataset.userExpanded = String(!details.open));
        if (internal.some(({session}) => session.status === 'running')) summary.append(statusDot('running'));
        details.append(summary, ...internal.map(({session, agent}) => sessionRow(session, selected, openSessions, agent)));
        group.children.push(details);
    }
    return [...groups.values()].filter(group => group.matchesProject || group.children.length)
        .filter(group => group.id || group.children.length);
}

export function renderSidebar(
    agents: AgentIdentity[],
    selected: string,
    selectedAgent: string,
    openSessions: Set<string>,
    sessions: ChatSession[],
    providers: Provider[],
    query: string,
    drafts: SidebarDraft[],
    projects: StoredProject[] = [],
    workspaces: StoredWorkspace[] = [],
    selectedWorkspace = '',
): void {
    const list = element('conversationList');
    const previous = new Map([...list.querySelectorAll<HTMLElement>('[data-agent-group]')].map(group => [
        group.dataset.agentGroup, group.dataset.userCollapsed,
    ]));
    const previousTeam = new Map([...list.querySelectorAll<HTMLDetailsElement>('details[data-team-history]')].map(group => [
        group.dataset.teamHistory || '', group.dataset.userExpanded,
    ]));
    const workspaceProjects = new Map(workspaces.map(workspace => [workspace.id, workspace.projectId]));
    const providerNames = new Map(providers.map(provider => [provider.id, provider.name]));
    const byAgent = new Map<string, ChatSession[]>();
    const draftsByAgent = new Map<string, SidebarDraft[]>();

    for (const draft of drafts) {
        if (draft.team || draft.projectId) continue;
        const related = draftsByAgent.get(draft.agentId) || [];
        related.push(draft);
        draftsByAgent.set(draft.agentId, related);
    }

    for (const session of sessions) {
        const related = byAgent.get(session.agentId) || [];
        related.push(session);
        byAgent.set(session.agentId, related);
    }

    const groups: HTMLElement[] = [];

    for (const agent of agents) {
        const allChats = byAgent.get(agent.id) || [];
        const identityMatches = [agent.name, agent.role, providerNames.get(agent.provider || '')].join(' ').toLocaleLowerCase().includes(query);
        const personal = allChats.filter(session => !session.teamManaged && !session.teamSource && !session.projectId
            && !workspaceProjects.get(session.workspaceId || ''));
        const chats = query && !identityMatches
            ? personal.filter(session => [session.title, session.workingDir, providerNames.get(session.provider)]
                .join(' ').toLocaleLowerCase().includes(query))
            : personal;

        const pending = (draftsByAgent.get(agent.id) || []).filter(draft => !query || identityMatches || draft.title.toLocaleLowerCase().includes(query));
        if (query && !identityMatches && !chats.length && !pending.length) continue;

        const group = create('section', 'agent-group');
        group.dataset.agentGroup = agent.id;
        const active = agent.id === selectedAgent;
        const preference = previous.get(agent.id);
        if (preference !== undefined) group.dataset.userCollapsed = preference;
        const expanded = !!query || preference === 'false' || (preference !== 'true'
            && (active || pending.length > 0 || chats.some(chat => openSessions.has(chat.id))));
        const current = allChats.find(session => session.status === 'running');
        const header = create('div', 'agent-group-header' + (active ? ' agent-current' : '') + (current ? ' agent-running' : ''));
        const toggle = create('button', 'agent-fold');
        toggle.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7.5 5 5 5-5 5"/></svg>';
        toggle.type = 'button';
        toggle.dataset.agentToggle = agent.id;
        toggle.setAttribute('aria-label', t('Expand or collapse chats for ', 'Mở hoặc thu gọn hội thoại của ') + agent.name);
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.disabled = !chats.length && !pending.length;

        const open = create('button', 'agent-row');
        open.type = 'button';
        open.dataset.agent = agent.id;
        open.setAttribute('aria-current', String(active));
        open.title = [agent.name, agent.role, providerNames.get(agent.provider || ''), current ? t('Working', 'Đang làm việc') : t('Open chat', 'Mở hội thoại')].filter(Boolean).join(' · ');
        const info = create('span', 'agent-row-info');
        const providerName = providerNames.get(agent.provider || '');
        const detail = current ? t('Working', 'Đang làm việc') : providerName || agent.role || '';
        info.append(create('strong', '', agent.name));
        if (detail) info.append(create('small', '', detail));
        open.append(avatar(agent), info, statusDot(current ? 'running' : 'idle'));

        const add = create('button', 'agent-new-chat');
        add.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4.5v11m-5.5-5.5h11"/></svg>';
        add.type = 'button';
        add.dataset.newAgentChat = agent.id;
        add.title = t('New chat with ', 'Hội thoại mới với ') + agent.name;
        add.setAttribute('aria-label', add.title);

        header.append(toggle, open, add);
        const children = create('div', 'agent-session-list');
        children.hidden = !expanded;
        for (const draft of pending) children.append(draftRow(draft));
        for (const session of chats) children.append(sessionRow(session, selected, openSessions));
        group.append(header, children);
        groups.push(group);
    }

    const projectGroups = projectChatGroups(agents, sessions, drafts, projects, workspaces, selected, openSessions,
        selectedWorkspace, query, previousTeam);
    if (!groups.length && (!query || !projectGroups.length)) {
        const empty = create('div', 'sidebar-empty');
        empty.append(
            create('strong', '', query ? t('No results', 'Không tìm thấy kết quả') : t('No AI agents yet', 'Chưa có AI agent')),
            create('p', '', query ? t('Try another search.', 'Thử một từ khóa khác.') : t('Create your first teammate to start chatting.', 'Tạo đồng đội đầu tiên để bắt đầu hội thoại.')),
        );
        if (!query) empty.append(actionButton('manage-agents', t('+ Create AI agent', '+ Tạo AI agent'), 'sidebar-create-agent'));
        groups.push(empty);
    }

    const projectPreferences = new Map([...list.querySelectorAll<HTMLDetailsElement>('details[data-project-id]')].map(group => [group.dataset.projectId || '', group.open]));
    list.replaceChildren(...groups, projectSidebar(projectGroups, query, projectPreferences));
}

const toolStatusLabels: Record<ToolStatus, string> = {
    running: t('Running', 'Đang chạy'), completed: t('Done', 'Xong'), failed: t('Incomplete', 'Không hoàn tất'), cancelled: t('Stopped', 'Đã dừng'),
};

function toolStatusLabel(tool: ToolActivity): string {
    return tool.status === 'failed' && (tool.details?.failure === 'exit' || tool.details?.failure === 'provider')
        ? t('Failed', 'Có lỗi') : toolStatusLabels[tool.status];
}

function durationLabel(startedAt?: number, updatedAt?: number): string {
    if (!Number.isFinite(startedAt) || !Number.isFinite(updatedAt)) return '';

    return formatDuration(Math.max(0, updatedAt! - startedAt!));
}

function formatDuration(milliseconds: number): string {
    const seconds = Math.floor(milliseconds / 1000);
    return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + t('m ', 'p ') + (seconds % 60) + 's';
}

function toolDuration(tool: ToolActivity): HTMLElement {
    const duration = create('span', 'runtime-tool-duration',
        durationLabel(tool.startedAt, tool.status === 'running' ? Date.now() : tool.updatedAt));
    if (tool.status === 'running' && Number.isFinite(tool.startedAt)) duration.dataset.toolStarted = String(tool.startedAt);
    return duration;
}

function runningToolLabel(tool: ToolActivity): string {
    const label = chatToolLabel(tool.action, tool.category, tool.details);
    return t('Running: ' + label, 'Đang ' + (label.startsWith('Công cụ') ? 'dùng ' : '') + label.charAt(0).toLocaleLowerCase('vi-VN') + label.slice(1));
}

function hasToolDetails(tool: ToolActivity): boolean {
    const detail = tool.details;
    if (!detail) return false;

    return !!detail.command || detail.waitSeconds !== undefined || detail.exitCode !== undefined
        || detail.resultCount !== undefined || detail.outputBytes !== undefined || !!detail.outputPreview?.length
        || !!detail.failure;
}

function unavailableToolDetails(count: number): HTMLElement {
    const text = count === 1
        ? t('No further recorded details for this call.', 'Không có thêm chi tiết đã ghi nhận cho lượt gọi này.')
        : t('No further recorded details for ' + count + ' calls.', 'Không có thêm chi tiết đã ghi nhận cho ' + count + ' lượt gọi.');
    return create('li', 'runtime-tool-unavailable', text);
}

function renderToolDetail(tool: ToolActivity): HTMLElement {
    const body = create('div', 'runtime-tool-detail-body');
    const detail = tool.details;
    if (!detail) {
        body.append(create('p', 'runtime-tool-note', t('Details unavailable in previous record.', 'Bản ghi cũ không có chi tiết.')));
        return body;
    }

    const fields = create('dl', 'runtime-tool-detail-fields');
    const copyLines: string[] = [chatToolLabel(tool.action, tool.category, detail), t('Status: ', 'Trạng thái: ') + toolStatusLabel(tool)];
    const elapsed = durationLabel(tool.startedAt, tool.status === 'running' ? Date.now() : tool.updatedAt);
    if (elapsed) copyLines.push((tool.status === 'running' ? t('Elapsed at snapshot: ', 'Thời gian lúc ghi nhận: ') : t('Elapsed: ', 'Thời gian: ')) + elapsed);
    const field = (name: string, value: string, monospace = false) => {
        fields.append(create('dt', '', name), create('dd', monospace ? 'runtime-tool-mono' : '', value));
        copyLines.push(name + ': ' + value);
    };
    if (detail.tool !== 'tool_call' && detail.tool !== 'other_tool') field(t('Tool', 'Công cụ'), detail.tool, true);
    if (detail.command) field(t('Command preview', 'Lệnh (đã lọc)'), detail.command, true);
    if (detail.waitSeconds !== undefined) field(t('Requested wait', 'Thời gian chờ'), detail.waitSeconds + 's');
    if (detail.exitCode !== undefined) field(t('Exit code', 'Mã thoát'), String(detail.exitCode), true);
    if (detail.resultCount !== undefined) field(t('Items reported', 'Số mục trả về'), String(detail.resultCount));
    if (detail.outputBytes !== undefined) {
        const size = detail.outputBytes.toLocaleString(locale() === 'vi' ? 'vi-VN' : 'en-US') + ' B';
        const lines = detail.outputLines === undefined ? size : detail.outputLines + t(' lines · ', ' dòng · ') + size;
        field(t('Output size', 'Dung lượng đầu ra'), lines);
    }
    const reasons = {
        exit: t('Command returned a non-zero exit code.', 'Lệnh trả về mã thoát khác 0.'),
        provider: t('Provider reported failure.', 'Nhà cung cấp báo lỗi.'),
        cancelled: t('Tool stopped.', 'Công cụ đã dừng.'),
        'missing-result': t('No final tool result was received.', 'Chưa nhận được kết quả cuối của công cụ.'),
    };
    if (detail.failure) field(t('Result', 'Kết quả'), reasons[detail.failure]);
    else if (tool.status === 'running') field(t('Result', 'Kết quả'), t('Waiting for tool result…', 'Đang chờ kết quả…'));
    body.append(fields);
    if (detail.outputPreview?.length) {
        const caption = t('Output excerpt (redacted)', 'Trích đầu ra (đã lọc)');
        const output = detail.outputPreview.join('\n');
        body.append(create('div', 'runtime-tool-detail-caption', caption), create('pre', 'runtime-tool-output', output));
        copyLines.push(caption + ':\n' + output);
    } else if (detail.outputBytes === 0) {
        const note = t('No output returned.', 'Không có đầu ra.');
        body.append(create('p', 'runtime-tool-note', note));
        copyLines.push(note);
    }
    if (detail.commandOmitted || detail.outputOmitted) {
        const note = t('Some arguments or output omitted for safety.', 'Đã ẩn một số tham số hoặc đầu ra để bảo mật.');
        body.append(create('p', 'runtime-tool-note', note));
        copyLines.push(note);
    }
    const header = create('div', 'runtime-tool-detail-header');
    header.append(create('span', '', t('Recorded details', 'Chi tiết đã ghi nhận')),
        copyButton(t('Copy details', 'Sao chép chi tiết'), copyLines.join('\n'), 'runtime-tool-copy'));
    body.prepend(header);
    return body;
}

function renderToolRow(tool: ToolActivity, turnId: string, openDetails: ReadonlySet<string>, index?: number): HTMLElement {
    const row = create('li', 'runtime-tool-item');
    const expandable = hasToolDetails(tool);
    const summary = expandable ? create('summary', 'runtime-tool-row') : create('div', 'runtime-tool-row runtime-tool-static');
    summary.dataset.toolStatus = tool.status;

    const action = chatToolLabel(tool.action, tool.category, tool.details);
    const command = tool.details?.command;
    const label = index === undefined ? action : '#' + index + ' · ' + action;
    summary.title = command ? label + ' · ' + command : label;
    const description = create('span', 'runtime-tool-label');
    description.append(create('span', 'runtime-tool-action', label));
    if (command) description.append(create('code', 'runtime-tool-command', command));

    summary.append(statusDot(tool.status), description,
        create('span', 'runtime-tool-state', toolStatusLabel(tool)), toolDuration(tool));
    if (!expandable) {
        row.append(summary);
        return row;
    }

    const details = create('details', 'runtime-tool-detail');
    const detailKey = JSON.stringify([turnId, tool.id]);
    details.dataset.toolDetail = detailKey;
    details.dataset.toolOutcome = tool.status;
    details.open = openDetails.has(detailKey);
    details.append(summary, renderToolDetail(tool));
    row.append(details);
    return row;
}

function renderToolActivity(turnId: string, tools: ToolActivity[], open: boolean, openGroups: ReadonlySet<string>, openDetails: ReadonlySet<string>): HTMLElement {
    const details = create('details', 'runtime-tools');
    details.dataset.toolTurn = turnId;
    details.open = open;

    // The runtime provides normalized start order, not exact transcript interleaving.
    const ordered = tools.every(tool => Number.isFinite(tool.startedAt))
        ? [...tools].sort((left, right) => left.startedAt! - right.startedAt!) : tools;
    const active = ordered.filter(tool => tool.status === 'running');
    const completed = ordered.filter(tool => tool.status === 'completed').length;
    const remaining = ordered.length - completed - active.length;
    const summary = create('summary', 'runtime-tool-summary');
    const text = active.length ? runningToolLabel(active[0]) : t('Tool activity', 'Hoạt động công cụ');
    const count = active.length > 1 ? active.length + t(' running', ' đang chạy')
        : active.length ? ordered.length + t(ordered.length === 1 ? ' step' : ' steps', ' bước')
            : ordered.length + t(ordered.length === 1 ? ' step' : ' steps', ' bước') + (remaining ? ' · ' + remaining + t(' incomplete', ' chưa hoàn tất') : '');
    if (active.length) summary.append(statusDot('running'));
    summary.append(create('span', 'runtime-tool-label', text), create('span', 'runtime-tool-count', count));
    if (active.length) summary.append(toolDuration(active[0]));
    const rows = create('ul', 'runtime-tool-rows');

    let unavailable = 0;
    for (const group of groupToolActivity(ordered)) {
        const first = group.tools[0];
        if (group.tools.length === 1) {
            rows.append(renderToolRow(first, turnId, openDetails));
            if (!hasToolDetails(first)) unavailable += 1;
            continue;
        }

        const row = create('li', 'runtime-tool-group');
        const repeated = create('details', 'runtime-repeated-tools');
        const groupKey = JSON.stringify([turnId, first.id]);
        repeated.dataset.toolGroup = groupKey;
        repeated.open = openGroups.has(groupKey);
        const groupSummary = create('summary', 'runtime-tool-group-summary');
        groupSummary.title = chatToolLabel(first.action, first.category, first.details);
        groupSummary.append(statusDot('completed'),
            create('span', 'runtime-tool-label', chatToolLabel(first.action, first.category, first.details)),
            create('span', 'runtime-tool-count', '×' + group.tools.length),
            create('span', 'runtime-tool-state', toolStatusLabels.completed));
        if (group.totalDurationMs !== undefined) {
            const total = formatDuration(group.totalDurationMs);
            groupSummary.append(create('span', 'runtime-tool-duration', t(total + ' total', 'Tổng ' + total)));
        }

        const children = create('ul', 'runtime-tool-group-rows');
        group.tools.forEach((tool, index) => children.append(renderToolRow(tool, turnId, openDetails, index + 1)));
        const missing = group.tools.filter(tool => !hasToolDetails(tool)).length;
        if (missing) children.append(unavailableToolDetails(missing));
        repeated.append(groupSummary, children);
        row.append(repeated);
        rows.append(row);
    }

    if (unavailable) rows.append(unavailableToolDetails(unavailable));
    details.append(summary, rows);
    return details;
}

function renderMessage(message: ChatMessage, agent: AgentIdentity, tools: ToolActivity[], expanded: boolean, openGroups: ReadonlySet<string>, openDetails: ReadonlySet<string>, drafting: boolean, infoOpen: boolean, teamManaged: boolean, teamInputOpen: boolean): HTMLElement {
    const user = message.role === 'user';
    const bubble = create('article', user ? 'runtime-message user-message' : 'runtime-message agent-message');
    bubble.classList.toggle('team-input-message', user && teamManaged);
    bubble.dataset.messageId = message.id;
    bubble.dataset.turnId = message.turnId;
    bubble.dataset.role = message.role;

    const header = create('header', 'message-header');
    if (!user) header.append(avatar(agent));

    const timestamp = create('time', '', timeLabel(message.createdAt));
    timestamp.dateTime = message.createdAt;
    const date = new Date(message.createdAt);
    if (Number.isFinite(date.getTime())) timestamp.title = date.toLocaleString(locale() === 'vi' ? 'vi-VN' : 'en-US');
    header.append(create('strong', '', user ? t('You', 'Bạn') : agent.name), timestamp);
    bubble.append(header);

    const content = create('div', 'runtime-content');
    if (user && teamManaged) renderTeamInput(content, message.content, message.id, teamInputOpen);
    else if (user) content.textContent = message.content;
    else if (message.content) renderMarkdown(content, message.content);
    else if (message.status === 'running') content.append(create('p', 'message-wait', t('Waiting for response…', 'Đang chờ phản hồi…')));

    if (!user && tools.length) bubble.append(renderToolActivity(message.turnId, tools, expanded, openGroups, openDetails));
    bubble.append(content);

    if (!user && message.error) {
        const details = create('details', 'runtime-run-details');
        details.append(create('summary', '', t('Error details', 'Chi tiết lỗi')), create('p', 'runtime-error', errorText(message.error)));
        details.open = message.status === 'failed';
        bubble.append(details);
    }

    if (!user && message.status !== 'idle') {
        const status = create('div', 'runtime-message-status');
        const progress = create('span', 'runtime-run-progress', progressLabel(message, drafting));
        if (drafting && message.status === 'running') progress.dataset.drafting = 'true';
        if (message.status === 'running') {
            status.append(statusDot(message.status), progress);
            bubble.append(status);
        } else {
            status.classList.add('response-actions');
            if (message.content) status.append(copyButton(t('Copy response', 'Sao chép phản hồi'), message.content, 'response-icon runtime-response-copy', true));
            const info = responseInfo(message, infoOpen);
            if (!teamManaged && message.status === 'completed' && message.content) status.append(createBranchButton(message));
            status.append(info.trigger, progress);
            bubble.append(status, info.panel);
        }
        if (message.status === 'failed' || message.status === 'interrupted') {
            const retry = actionButton('retry-turn', t('Retry', 'Thử lại'), 'runtime-retry');
            retry.dataset.turn = message.turnId;
            bubble.append(retry);
        }
    }

    if (user && message.content && !teamManaged) bubble.append(createBranchButton(message));

    return bubble;
}

export function renderMessages(
    transcript: HTMLElement,
    messages: ChatMessage[],
    agent: AgentIdentity,
    loading: boolean,
    error: string,
    newSession: boolean,
    tools: ReadonlyMap<string, ToolActivity[]> = new Map(),
    queuedPrompt?: string,
    draftingTurn?: string,
    teamManaged = false,
): void {
    const scrollTop = transcript.scrollTop;
    const stickToBottom = transcript.scrollHeight - scrollTop - transcript.clientHeight < 80;
    const container = create('div', 'transcript-inner');

    if (loading && !messages.length) container.append(create('p', 'runtime-empty', t('Loading conversation…', 'Đang tải hội thoại…')));

    const opened = new Set([...transcript.querySelectorAll<HTMLDetailsElement>('[data-tool-turn][open]')].map(details => details.dataset.toolTurn));
    const openGroups = new Set([...transcript.querySelectorAll<HTMLDetailsElement>('[data-tool-group][open]')]
        .map(details => details.dataset.toolGroup!));
    const openDetails = new Set([...transcript.querySelectorAll<HTMLDetailsElement>('[data-tool-detail][open]')]
        .map(details => details.dataset.toolDetail!));
    const openInfo = new Set([...transcript.querySelectorAll<HTMLButtonElement>('[data-message-info][aria-expanded=true]')]
        .map(details => details.dataset.messageInfo!));
    const openedTeamInput = new Set([...transcript.querySelectorAll<HTMLDetailsElement>('[data-team-input][open]')]
        .map(details => details.dataset.teamInput!));
    for (const message of messages) container.append(renderMessage(message, agent, tools.get(message.turnId) || [],
        opened.has(message.turnId), openGroups, openDetails, draftingTurn === message.turnId, openInfo.has(message.id),
        teamManaged, openedTeamInput.has(message.id)));

    if (!loading && !messages.length && !error && !queuedPrompt) {
        const welcome = create('div', 'runtime-welcome');
        if (agent.id) {
            welcome.append(avatar(agent, 'welcome-avatar'), create('h2', '', agent.name),
                create('p', '', newSession ? t('Start a conversation', 'Bắt đầu hội thoại') : t('Send a message to continue', 'Gửi tin nhắn để tiếp tục')));
        } else {
            welcome.append(create('img', 'welcome-logo'), create('h2', '', t('Get started with Clawen', 'Bắt đầu cùng Clawen')),
                create('p', '', t('Create an AI agent to start your workspace.', 'Tạo một AI agent để bắt đầu không gian làm việc của bạn.')),
                actionButton('manage-agents', t('Create AI agent', 'Tạo AI agent'), 'welcome-action'));
            (welcome.firstChild as HTMLImageElement).src = 'icon.png';
        }
        container.append(welcome);
    }

    if (queuedPrompt) {
        const user = create('article', 'runtime-message user-message');
        user.dataset.role = 'user';
        user.append(create('div', 'runtime-content', queuedPrompt));

        const thinking = create('article', 'runtime-message agent-message');
        thinking.dataset.queuedPrompt = 'true';
        thinking.setAttribute('role', 'status');
        const header = create('header', 'message-header');
        header.append(avatar(agent), create('strong', '', agent.name));
        const status = create('div', 'runtime-message-status');
        status.append(statusDot('running'), create('span', '', t('Getting ready…', 'Đang chuẩn bị…')));
        const content = create('div', 'runtime-content');
        content.append(create('p', 'message-wait', t('The agent is preparing a response.', 'Agent đang chuẩn bị phản hồi.')));
        thinking.append(header, content, status);

        container.append(user, thinking);
    }

    if (error) container.append(create('p', 'runtime-error', errorText(error)));

    transcript.replaceChildren(container);
    transcript.scrollTop = stickToBottom ? transcript.scrollHeight : scrollTop;
}

function updateMessageProgress(bubble: HTMLElement, message: ChatMessage | undefined, drafting: boolean): void {
    if (message?.status !== 'running') return;

    const progress = bubble.querySelector<HTMLElement>('.runtime-run-progress');
    if (!progress) return;

    if (drafting) progress.dataset.drafting = 'true';
    else delete progress.dataset.drafting;
    progress.textContent = progressLabel(message, drafting);
}

interface ToolFocus {
    selector: string;
    copy: boolean;
}

function toolFocus(root: HTMLElement): ToolFocus | undefined {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !root.contains(active)) return;

    const detail = active.closest<HTMLElement>('[data-tool-detail], [data-tool-group], [data-tool-turn]');
    if (!detail) return;

    const key = ['data-tool-detail', 'data-tool-group', 'data-tool-turn'].find(attribute => detail.hasAttribute(attribute));
    if (!key) return;

    return {
        selector: '[' + key + '="' + CSS.escape(detail.getAttribute(key) || '') + '"]',
        copy: active.classList.contains('runtime-tool-copy'),
    };
}

function restoreToolFocus(root: HTMLElement, focus?: ToolFocus): void {
    if (!focus) return;

    const target = root.matches(focus.selector) ? root : root.querySelector<HTMLElement>(focus.selector);
    const control = focus.copy && target?.querySelector<HTMLElement>('.runtime-tool-copy');
    (control || target?.querySelector<HTMLElement>('summary') || root.querySelector<HTMLElement>('summary'))?.focus({ preventScroll: true });
}

export function updateVisibleTools(
    transcript: HTMLElement, turnId: string, tools: ToolActivity[], message?: ChatMessage, drafting = false,
): boolean {
    const bubble = transcript.querySelector<HTMLElement>('[data-role="assistant"][data-turn-id="' + CSS.escape(turnId) + '"]');
    const content = bubble?.querySelector('.runtime-content');
    if (!bubble || !content) return false;

    const previous = bubble.querySelector<HTMLDetailsElement>('[data-tool-turn]');
    if (!tools.length) {
        previous?.remove();
        return true;
    }

    const stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
    const scrollTop = transcript.scrollTop;
    const focus = previous && toolFocus(previous);
    const groups = new Set([...previous?.querySelectorAll<HTMLDetailsElement>('[data-tool-group][open]') || []]
        .map(group => group.dataset.toolGroup!));
    const details = new Set([...previous?.querySelectorAll<HTMLDetailsElement>('[data-tool-detail][open]') || []]
        .map(detail => detail.dataset.toolDetail!));
    const replacement = renderToolActivity(turnId, tools, !!previous?.open, groups, details);

    if (previous) previous.replaceWith(replacement);
    else content.before(replacement);

    updateMessageProgress(bubble, message, drafting);

    restoreToolFocus(replacement, focus || undefined);
    transcript.scrollTop = stickToBottom ? transcript.scrollHeight : scrollTop;

    return true;
}

export function updateVisibleMessage(transcript: HTMLElement, message: ChatMessage, drafting: boolean): boolean {
    const content = transcript.querySelector<HTMLElement>(
        '[data-message-id="' + CSS.escape(message.id) + '"] .runtime-content',
    );

    if (!content) return false;

    const stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
    renderMarkdown(content, message.content);
    // This path runs only on an actual provider text delta, not an idle timer.
    if (content.parentElement) updateMessageProgress(content.parentElement, message, drafting);

    if (stickToBottom) transcript.scrollTop = transcript.scrollHeight;

    return true;
}

export function updateRunningDuration(transcript: HTMLElement, message: ChatMessage | undefined): void {
    for (const node of transcript.querySelectorAll<HTMLElement>('[data-tool-started]')) {
        node.textContent = durationLabel(Number(node.dataset.toolStarted), Date.now());
    }
    if (!message || message.status !== 'running') return;

    const label = transcript.querySelector<HTMLElement>(
        '[data-message-id="' + CSS.escape(message.id) + '"] .runtime-run-progress',
    );
    if (label) label.textContent = progressLabel(message, (label as HTMLElement).dataset.drafting === 'true');
}

export function configureRuntimeChrome(): void {
    document.title = `Clawen · v${APP_VERSION}`;
    document.querySelector<HTMLElement>('.top-title span')!.textContent = `v${APP_VERSION}`;
    document.body.classList.add('runtime-live');
    element('workspaceRail').hidden = false;
    element('previewNavigation').hidden = true;
    element('runtimeRosterControls').hidden = false;
    element('conversationLabel').hidden = true;
    element('manageAgents').addEventListener('click', () => window.dispatchEvent(new CustomEvent('clawen:manage-agents')));
    element('previewChat').hidden = true;
    element('paneWorkspace').hidden = false;
    element('officeMetaLabel').textContent = t('Workspace', 'Không gian làm việc');
    document.querySelector<HTMLElement>('.office-caption')!.textContent = t('0 agents', '0 agent');
    document.querySelector<HTMLElement>('.office-footer .section-label')!.textContent = t('Activity', 'Hoạt động');
    element('officeActivityTime').hidden = true;

    const sidebar = element('sidebarToggle');
    const theme = element('themeButton');
    const settings = element('settingsBottom');
    for (const button of [sidebar, theme, settings]) button.classList.add('rail-button');

    element('railChat').after(sidebar);
    element('railUtilities').append(theme, settings);
}
