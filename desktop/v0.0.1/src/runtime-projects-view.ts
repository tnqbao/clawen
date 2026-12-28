import { t } from './i18n.js';
import type { StoredProject, StoredWorkspace } from './roster-client.js';

interface ProjectSidebar {
    projects: StoredProject[];
    workspaces: StoredWorkspace[];
    selectedWorkspace: string;
    query: string;
    previous: Map<string, boolean>;
}

const folderIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5h6l2 2h7v9h-15z"/></svg>';
const folderPlusIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5h6l2 2h7v9h-15zM10 9v5m-2.5-2.5h5"/></svg>';
const moreIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r=".8"/><circle cx="10" cy="10" r=".8"/><circle cx="16" cy="10" r=".8"/></svg>';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

function icon(html = folderIcon): HTMLElement {
    const mark = element('span', 'project-sidebar-icon');
    mark.innerHTML = html;
    return mark;
}

function control(action: string, label: string, image: string): HTMLButtonElement {
    const button = element('button', 'project-sidebar-control');
    button.type = 'button';
    button.dataset.action = action;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(image));
    return button;
}

function workspaceRow(workspace: StoredWorkspace, selected: string): HTMLButtonElement {
    const row = element('button', 'project-workspace-row');
    row.type = 'button';
    row.dataset.workspaceId = workspace.id;
    row.classList.toggle('selected', workspace.id === selected);
    row.setAttribute('aria-current', String(workspace.id === selected));
    row.title = workspace.path;
    row.append(icon(), element('span', 'project-workspace-name', workspace.name));
    return row;
}

export function projectSidebar(model: ProjectSidebar): HTMLElement {
    const section = element('section', 'project-sidebar');
    section.setAttribute('aria-label', t('Projects', 'Dự án'));
    const header = element('div', 'project-sidebar-header');
    const add = control('project-add-folder', t('Open folder', 'Mở thư mục'), folderPlusIcon);
    const manage = control('manage-projects', t('Manage projects and workspaces', 'Quản lý dự án và workspace'), moreIcon);
    manage.id = 'manageProjects';
    header.append(element('span', 'project-sidebar-label', t('Projects', 'Dự án')), add, manage);
    section.append(header);

    const folders = new Map<string, StoredWorkspace[]>();
    for (const workspace of model.workspaces) {
        const children = folders.get(workspace.projectId) || [];
        children.push(workspace);
        folders.set(workspace.projectId, children);
    }

    const matches = (workspace: StoredWorkspace) => !model.query
        || [workspace.name, workspace.path].join(' ').toLocaleLowerCase().includes(model.query);
    for (const project of model.projects) {
        const projectMatch = !model.query || [project.name, project.rootDir].join(' ').toLocaleLowerCase().includes(model.query);
        const children = (folders.get(project.id) || []).filter(workspace => projectMatch || matches(workspace));

        if (!projectMatch && !children.length) continue;

        const group = element('details', 'project-sidebar-group');
        group.dataset.projectId = project.id;
        group.open = !!model.query || (model.previous.get(project.id) ?? true);
        const heading = element('summary', 'project-sidebar-project');
        heading.title = project.rootDir;
        heading.append(element('span', 'project-sidebar-chevron', '›'), icon(), element('span', 'project-workspace-name', project.name));
        group.append(heading);

        const list = element('div', 'project-sidebar-children');
        for (const workspace of children) list.append(workspaceRow(workspace, model.selectedWorkspace));
        if (!children.length && !model.query) list.append(element('small', 'project-sidebar-empty', t('No workspaces', 'Chưa có workspace')));
        group.append(list);
        section.append(group);
    }

    for (const workspace of folders.get('') || []) {
        if (matches(workspace)) section.append(workspaceRow(workspace, model.selectedWorkspace));
    }

    if (section.children.length === 1 && !model.query) {
        const empty = element('button', 'project-workspace-row project-sidebar-empty');
        empty.type = 'button';
        empty.dataset.action = 'project-add-folder';
        empty.append(icon(folderPlusIcon), element('span', 'project-workspace-name', t('Open folder…', 'Mở thư mục…')));
        section.append(empty);
    }

    return section;
}
