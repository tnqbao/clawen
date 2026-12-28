import { MASCOTS, type AgentInput, type Mascot, type ProjectInput, type RosterBinding,
    type StoredAgent, type StoredProject, type StoredWorkspace, type WorkspaceInput,
} from './roster-client.js';

type Mode = 'agents' | 'projects' | 'choose';

const TITLES: Record<Mode, string> = {
    agents: 'AI agents',
    projects: 'Dự án và workspace',
    choose: 'Chọn workspace',
};

function element<K extends keyof HTMLElementTagNameMap>(name: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(name);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

const ICONS = {
    close: 'M6 6l12 12M18 6 6 18',
    folder: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3z',
    plus: 'M12 5v14M5 12h14',
    edit: 'M4 20l4-.8L19 8l-3-3L5 16zM14 7l3 3',
    delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7',
    open: 'M5 12h13m-6-6 6 6-6 6',
    lock: 'M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5z',
} as const;

type Icon = keyof typeof ICONS;

function icon(name: Icon): SVGSVGElement {
    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    const path = document.createElementNS(namespace, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', ICONS[name]);
    svg.append(path);
    return svg;
}

function iconButton(label: string, name: Icon, action: () => void, iconOnly = false): HTMLButtonElement {
    const node = button(iconOnly ? '' : label, action);
    node.prepend(icon(name));
    node.setAttribute('aria-label', label);
    node.title = label;
    if (iconOnly) node.classList.add('roster-icon-button');
    return node;
}

function commandButton(label: string, name: Icon, action: () => void): HTMLButtonElement {
    const node = iconButton(label, name, action);
    node.classList.add('roster-command');
    return node;
}

function button(text: string, action: () => void): HTMLButtonElement {
    const node = element('button', '', text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
}

function textInput(value = '', limit = 128): HTMLInputElement {
    const node = element('input');
    node.type = 'text';
    node.value = value;
    node.maxLength = limit;
    return node;
}

function textarea(value = '', limit = 2048): HTMLTextAreaElement {
    const node = element('textarea');
    node.value = value;
    node.maxLength = limit;
    node.rows = 3;
    return node;
}

function labeled(label: string, control: HTMLElement): HTMLLabelElement {
    const wrapper = element('label', 'roster-field');
    if (control.matches('input, textarea, select')) control.setAttribute('aria-label', label);

    wrapper.append(element('span', '', label), control);
    return wrapper;
}

function select(options: { value: string; label: string }[], selected = ''): HTMLSelectElement {
    const node = element('select');
    for (const option of options) {
        const row = element('option', '', option.label);
        row.value = option.value;
        node.append(row);
    }

    node.value = selected;
    return node;
}

function message(error: unknown): string {
    if (error instanceof Error) return error.message;
    return typeof error === 'string' ? error : 'Không thể lưu thay đổi.';
}

function changed(): void {
    window.dispatchEvent(new CustomEvent('clawen:roster-changed'));
}

class RosterDialog {
    private readonly dialog: HTMLElement;
    private readonly modal?: HTMLDialogElement;
    private readonly title = element('h2');
    private readonly body = element('div', 'roster-body');
    private readonly error = element('p', 'roster-error');
    private mode: Mode = 'agents';
    private revision = 0;
    private busy = false;

    constructor(private readonly binding: RosterBinding, host?: HTMLElement, private readonly leave?: () => void) {
        this.modal = host ? undefined : element('dialog', 'roster-dialog');
        this.dialog = this.modal || element('section', 'roster-dialog roster-inline');
        const header = element('header', 'roster-header');
        header.append(this.title);
        if (this.modal) header.append(iconButton('Đóng', 'close', () => this.close(), true));

        this.error.setAttribute('role', 'alert');
        this.dialog.append(header, this.error, this.body);
        this.modal?.addEventListener('close', () => {
            if (this.modal?.open) return;

            this.revision++;
            this.body.replaceChildren();
        });
        (host || document.body).append(this.dialog);
    }

    open(mode: Mode): void {
        this.mode = mode;
        this.title.textContent = TITLES[mode];
        this.dialog.setAttribute('aria-label', TITLES[mode]);
        if (this.modal && !this.modal.open) this.modal.showModal();
        void this.refresh();
    }

    private close(): void {
        if (this.modal) this.modal.close();
        else this.leave?.();
    }

    private async refresh(): Promise<void> {
        const revision = ++this.revision;
        this.error.textContent = '';
        this.title.textContent = TITLES[this.mode];
        this.dialog.setAttribute('aria-label', TITLES[this.mode]);
        this.body.replaceChildren(element('p', 'roster-message', 'Đang tải…'));

        try {
            if (this.mode === 'agents') {
                const agents = await this.binding.ListAgents();
                if (revision !== this.revision) return;
                this.renderAgents(agents || []);
                return;
            }

            const [projects, workspaces] = await Promise.all([
                this.binding.ListProjects(), this.binding.ListWorkspaces(''),
            ]);
            if (revision !== this.revision) return;
            this.renderProjects(projects || [], workspaces || []);
        } catch (error) {
            if (revision !== this.revision) return;
            this.body.replaceChildren();
            this.error.textContent = message(error);
        }
    }

    private async act(action: () => Promise<unknown>, after?: () => void): Promise<void> {
        if (this.busy) return;

        this.busy = true;
        this.error.textContent = '';
        const revision = this.revision;
        const controls = [...this.body.querySelectorAll<HTMLButtonElement>('button')];
        controls.forEach(control => control.disabled = true);

        try {
            await action();
            changed();
            if (revision !== this.revision) return;
            if (after) after();
            else await this.refresh();
        } catch (error) {
            if (revision === this.revision) this.error.textContent = message(error);
        } finally {
            this.busy = false;
            controls.forEach(control => control.disabled = false);
        }
    }

    private openAgent(agent: StoredAgent): void {
        this.close();
        window.dispatchEvent(new CustomEvent('clawen:agent-open', { detail: { id: agent.id } }));
    }

    private openWorkspace(workspace: StoredWorkspace): void {
        this.close();
        window.dispatchEvent(new CustomEvent('clawen:workspace-open', {
            detail: { id: workspace.id, path: workspace.path, projectId: workspace.projectId },
        }));
    }

    private confirmDelete(label: string, action: () => Promise<void>): void {
        const prompt = element('div', 'roster-confirm');
        prompt.append(element('p', '', 'Xóa ' + label + ' khỏi Clawen? Tệp trên máy và lịch sử liên quan sẽ không bị xóa.'));
        prompt.append(button('Hủy', () => prompt.remove()), button('Xác nhận xóa', () => void this.act(action)));
        this.body.querySelector('.roster-confirm')?.remove();
        this.body.prepend(prompt);
    }

    private renderAgents(agents: StoredAgent[]): void {
        const list = element('div', 'roster-list');
        list.append(commandButton('Tạo AI agent', 'plus', () => this.agentForm()));
        if (!agents.length) list.append(element('p', 'roster-message', 'Chưa có AI agent. Tạo agent đầu tiên để bắt đầu một hội thoại.'));

        for (const agent of agents) {
            const row = element('article', 'roster-row');
            const image = element('img', 'roster-avatar');
            image.src = 'avatars/' + (MASCOTS.includes(agent.avatar) ? agent.avatar : 'black') + '.png';
            image.alt = '';
            const description = element('div', 'roster-row-text');
            description.append(element('strong', '', agent.name),
                element('small', '', (agent.purpose || 'Chưa đặt mục đích') + ' · ' + (agent.provider || 'Chưa chọn provider')));
            if (agent.legacy) description.append(element('small', 'roster-muted', 'Nhập từ hội thoại cũ'));
            const actions = element('div', 'roster-actions');
            actions.append(iconButton('Mở hội thoại', 'open', () => this.openAgent(agent)),
                iconButton('Sửa', 'edit', () => this.agentForm(agent), true),
                iconButton('Xóa', 'delete', () => this.confirmDelete(agent.name, () => this.binding.DeleteAgent(agent.id)), true));
            row.append(image, description, actions);
            list.append(row);
        }

        this.body.replaceChildren(list);
        list.querySelector<HTMLButtonElement>('.roster-command')?.focus();
    }

    private agentForm(agent?: StoredAgent): void {
        const name = textInput(agent?.name);
        name.required = true;
        const purpose = textarea(agent?.purpose, 1024);
        const persona = textarea(agent?.persona, 16 * 1024);
        const provider = select([
            { value: '', label: 'Chưa cấu hình' },
            { value: 'codex', label: 'Codex' },
            { value: 'claude', label: 'Claude Code' },
        ], agent?.provider);

        let avatar: Mascot = agent && MASCOTS.includes(agent.avatar) ? agent.avatar : 'black';
        const tiles = element('div', 'roster-mascots');
        tiles.setAttribute('role', 'group');
        tiles.setAttribute('aria-label', 'Chọn avatar');
        for (const mascot of MASCOTS) {
            const tile = button('', () => {
                avatar = mascot;
                for (const item of tiles.querySelectorAll('button')) {
                    item.setAttribute('aria-pressed', String(item.dataset.mascot === avatar));
                }
            });
            tile.dataset.mascot = mascot;
            tile.setAttribute('aria-label', mascot);
            tile.setAttribute('aria-pressed', String(mascot === avatar));
            const image = element('img');
            image.src = 'avatars/' + mascot + '.png';
            image.alt = '';
            tile.append(image);
            tiles.append(tile);
        }

        const form = this.form(agent ? 'Sửa AI agent' : 'Tạo AI agent', async () => {
            const input: AgentInput = {
                name: name.value, avatar, purpose: purpose.value, persona: persona.value,
                provider: provider.value, permissionMode: 'read-only',
            };
            return agent ? this.binding.UpdateAgent(agent.id, input) : this.binding.CreateAgent(input);
        });
        const fields = element('div', 'roster-fields');
        purpose.rows = 2;
        const policy = element('p', 'roster-policy', 'Chỉ đọc · Agent không được ghi tệp hoặc thực thi lệnh tùy ý.');
        policy.prepend(icon('lock'));
        fields.append(labeled('Tên AI agent', name), element('span', 'roster-field-title', 'Avatar'), tiles,
            labeled('Mục đích', purpose), labeled('Persona / phong cách làm việc', persona),
            labeled('Provider', provider), policy);
        form.insertBefore(fields, form.lastChild);
        this.body.replaceChildren(form);
        name.focus();
    }

    private form(title: string, save: () => Promise<unknown>, after?: () => void): HTMLFormElement {
        const form = element('form', 'roster-form');
        this.title.textContent = title;
        this.dialog.setAttribute('aria-label', title);
        const actions = element('div', 'roster-form-actions');
        const submit = element('button', 'roster-primary', 'Lưu');
        submit.type = 'submit';
        actions.append(button('Quay lại', () => void this.refresh()), submit);
        form.append(actions);
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (form.reportValidity()) void this.act(save, after);
        });
        return form;
    }

    private folderField(value: string): { wrapper: HTMLElement; path: HTMLInputElement } {
        const path = textInput(value, 32768);
        path.readOnly = true;
        path.setAttribute('aria-label', 'Thư mục trên máy');
        path.placeholder = 'Chưa chọn thư mục';
        const wrapper = element('div', 'roster-folder');
        const picker = iconButton('Chọn thư mục…', 'folder', () => {
            picker.disabled = true;
            this.error.textContent = '';
            void this.binding.PickWorkspace().then(picked => {
                if (picked) path.value = picked;
            }).catch(error => this.error.textContent = message(error)).finally(() => picker.disabled = false);
        });
        wrapper.append(path, picker);
        return { wrapper: labeled('Thư mục trên máy', wrapper), path };
    }

    private renderProjects(projects: StoredProject[], workspaces: StoredWorkspace[]): void {
        const list = element('div', 'roster-list');
        const commands = element('div', 'roster-commands');
        commands.append(commandButton('Tạo dự án', 'plus', () => this.projectForm()),
            commandButton('Thêm thư mục', 'folder', () => this.workspaceForm(projects)));
        list.append(commands);

        const standalone = workspaces.filter(workspace => !workspace.projectId);
        const byProject = new Map<string, StoredWorkspace[]>();
        for (const workspace of workspaces) {
            if (!workspace.projectId) continue;
            const children = byProject.get(workspace.projectId) || [];
            children.push(workspace);
            byProject.set(workspace.projectId, children);
        }

        if (!projects.length && !standalone.length) {
            list.append(element('p', 'roster-message', 'Chưa có thư mục. Chọn thư mục trên máy hoặc tạo dự án để bắt đầu.'));
        }

        for (const project of projects) {
            const wrapper = element('section', 'roster-project');
            const row = element('article', 'roster-row');
            const description = element('div', 'roster-row-text');
            description.append(element('strong', '', project.name), element('small', '', project.rootDir));
            if (project.description) description.append(element('small', '', project.description));
            const actions = element('div', 'roster-actions');
            actions.append(iconButton('Thêm workspace', 'plus', () => this.workspaceForm(projects, undefined, project.id), true),
                iconButton('Sửa', 'edit', () => this.projectForm(project), true),
                iconButton('Xóa', 'delete', () => this.confirmDelete(project.name, () => this.binding.DeleteProject(project.id)), true));
            row.append(icon('folder'), description, actions);
            wrapper.append(row);
            const items = byProject.get(project.id) || [];
            if (!items.length) wrapper.append(element('p', 'roster-muted', 'Chưa có workspace trong project.'));
            for (const workspace of items) wrapper.append(this.workspaceRow(projects, workspace));
            list.append(wrapper);
        }

        if (standalone.length) {
            list.append(element('h4', '', 'Thư mục độc lập'));
            for (const workspace of standalone) list.append(this.workspaceRow(projects, workspace));
        }

        this.body.replaceChildren(list);
        list.querySelector<HTMLButtonElement>('.roster-command')?.focus();
    }

    private workspaceRow(projects: StoredProject[], workspace: StoredWorkspace): HTMLElement {
        const row = element('article', 'roster-row roster-workspace');
        const description = element('div', 'roster-row-text');
        description.append(element('strong', '', workspace.name), element('small', '', workspace.path));
        if (workspace.legacy) description.append(element('small', 'roster-muted', 'Nhập từ hội thoại cũ'));
        const actions = element('div', 'roster-actions');
        actions.append(iconButton('Mở', 'open', () => this.openWorkspace(workspace)),
            iconButton('Sửa', 'edit', () => this.workspaceForm(projects, workspace), true),
            iconButton('Xóa', 'delete', () => this.confirmDelete(workspace.name, () => this.binding.DeleteWorkspace(workspace.id)), true));
        row.append(icon('folder'), description, actions);
        return row;
    }

    private projectForm(project?: StoredProject): void {
        const name = textInput(project?.name);
        name.required = true;
        const description = textarea(project?.description);
        const folder = this.folderField(project?.rootDir || '');
        const form = this.form(project ? 'Sửa dự án' : 'Tạo dự án', async () => {
            if (!folder.path.value) throw new Error('Hãy chọn thư mục project.');
            const input: ProjectInput = { name: name.value, description: description.value, rootDir: folder.path.value };
            return project ? this.binding.UpdateProject(project.id, input) : this.binding.CreateProject(input);
        });
        const fields = element('div', 'roster-fields');
        fields.append(labeled('Tên dự án', name), labeled('Mô tả', description), folder.wrapper,
            element('p', 'roster-muted', 'Thư mục gốc sẽ được đăng ký thành workspace trong project. Không di chuyển hoặc sao chép tệp.'));
        form.insertBefore(fields, form.lastChild);
        this.body.replaceChildren(form);
        name.focus();
    }

    private workspaceForm(projects: StoredProject[], workspace?: StoredWorkspace, projectId = ''): void {
        const name = textInput(workspace?.name);
        name.placeholder = 'Theo tên thư mục nếu để trống';
        const folder = this.folderField(workspace?.path || '');
        const project = select([
            { value: '', label: 'Thư mục độc lập' },
            ...projects.map(item => ({ value: item.id, label: item.name })),
        ], workspace?.projectId || projectId);

        let saved: StoredWorkspace | undefined;
        const choose = this.mode === 'choose';
        const form = this.form(workspace ? 'Sửa workspace' : 'Thêm workspace', async () => {
            if (!folder.path.value) throw new Error('Hãy chọn thư mục workspace.');
            const input: WorkspaceInput = { name: name.value, path: folder.path.value, projectId: project.value };
            saved = workspace
                ? await this.binding.UpdateWorkspace(workspace.id, input)
                : await this.binding.CreateWorkspace(input);
        }, choose ? () => {
            if (saved) this.openWorkspace(saved);
        } : undefined);
        const fields = element('div', 'roster-fields');
        fields.append(labeled('Tên workspace', name), labeled('Thuộc project', project), folder.wrapper,
            element('p', 'roster-muted', 'Đăng ký đường dẫn thư mục hiện có. Clawen không tạo hoặc xóa thư mục trên máy.'));
        form.insertBefore(fields, form.lastChild);
        this.body.replaceChildren(form);
        name.focus();
    }
}

let installedBinding: RosterBinding | undefined;

export function installRosterControls(binding: RosterBinding): void {
    if (installedBinding) return;

    installedBinding = binding;
    const style = element('link');
    style.rel = 'stylesheet';
    style.href = 'roster.css';
    document.head.append(style);

    const dialog = new RosterDialog(binding);
    window.addEventListener('clawen:manage-agents', () => dialog.open('agents'));
    window.addEventListener('clawen:manage-projects', () => dialog.open('projects'));
    window.addEventListener('clawen:choose-workspace', () => dialog.open('choose'));
}

export function mountRosterSettings(host: HTMLElement, mode: 'agents' | 'projects', leave: () => void): void {
    if (!installedBinding) {
        host.append(element('p', 'roster-message', 'Mở Clawen desktop để quản lý dữ liệu cục bộ.'));
        return;
    }

    new RosterDialog(installedBinding, host, leave).open(mode);
}
