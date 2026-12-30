import { translate } from './i18n.js';

export interface ProjectChatGroup {
    id: string;
    name: string;
    path: string;
    workspaceId?: string;
    children: HTMLElement[];
    active: boolean;
    latest: string;
}

const folderIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5h6l2 2h7v9h-15z"/></svg>';
const chevronIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7.5 5 5 5-5 5"/></svg>';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

function icon(html: string, extra = ''): HTMLElement {
    const mark = element('span', 'project-sidebar-icon ' + extra);
    mark.innerHTML = html;
    return mark;
}

function control(action: string, label: string, caption: string): HTMLButtonElement {
    const button = element('button', 'project-sidebar-control');
    button.type = 'button';
    button.dataset.action = action;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.textContent = caption;
    return button;
}

function newChat(group: ProjectChatGroup, caption: string): HTMLButtonElement {
    const button = control('project-new-chat', translate('runtime_projects_view_new_chat_in') + group.name, caption);
    button.dataset.project = group.id;
    if (group.workspaceId) button.dataset.workspaceId = group.workspaceId;
    return button;
}

export function projectSidebar(groups: ProjectChatGroup[], query: string, previous: ReadonlyMap<string, boolean>): HTMLElement {
    const section = element('section', 'project-sidebar');
    section.setAttribute('aria-label', translate('runtime_projects_view_projects'));
    const header = element('div', 'project-sidebar-header');
    const manage = control('manage-projects', translate('runtime_projects_view_manage_projects'), translate('runtime_projects_view_manage'));
    manage.id = 'manageProjects';
    const add = control('team-new-chat', translate('runtime_projects_view_new_project_chat'), '+');
    header.append(element('span', 'project-sidebar-label', translate('runtime_projects_view_projects')), manage, add);
    section.append(header);

    const ordered = [...groups].sort((a, b) => Number(b.active) - Number(a.active)
        || b.latest.localeCompare(a.latest) || a.name.localeCompare(b.name));
    for (const project of ordered) {
        const group = element('details', 'project-sidebar-group');
        group.dataset.projectId = project.id;
        group.open = !!query || project.active || (previous.get(project.id) ?? false);
        const heading = element('summary', 'project-sidebar-project');
        heading.title = project.path || project.name;
        heading.classList.toggle('selected', project.active);
        heading.append(icon(chevronIcon, 'project-sidebar-chevron'), icon(folderIcon), element('span', 'project-workspace-name', project.name));
        if (project.id && project.path) {
            const search = control('project-history-search', translate('history_search_title'), '');
            search.dataset.project = project.id;
            search.append(icon('<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="4.5"/><path d="m12 12 4 4"/></svg>'));
            const memory = control('project-memory', translate('project_memory_title'), '');
            memory.dataset.project = project.id;
            memory.append(icon('<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="4" y="3" width="12" height="14" rx="2"/><path d="M7 7h6M7 10h6M7 13h4"/></svg>'));
            heading.append(search, memory);
        }
        if (project.id) heading.append(newChat(project, '+'));
        group.append(heading);

        const list = element('div', 'project-sidebar-children');
        list.append(...project.children);
        if (!project.children.length) {
            list.append(newChat(project, translate('runtime_projects_view_start_a_chat')));
        }
        group.append(list);
        section.append(group);
    }

    if (!ordered.length && !query) section.append(element('small', 'project-sidebar-empty', translate('runtime_projects_view_no_projects_yet')));
    return section;
}
