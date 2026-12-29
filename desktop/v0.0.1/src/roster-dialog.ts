import { t } from './i18n.js';
import { MASCOTS, permissionDescription, permissionLimit, type AgentInput, type Mascot, type ProjectInput, type RosterBinding,
    type StoredAgent, type StoredProject, type StoredWorkspace, type WorkspaceInput,
} from './roster-client.js';

type Mode = 'agents' | 'projects' | 'choose';

function titleFor(mode: Mode): string {
    const titles: Record<Mode, string> = {
        agents: 'AI agents',
        projects: t('Projects and workspaces', 'Dự án và workspace'),
        choose: t('Choose workspace', 'Chọn workspace'),
    };
    return titles[mode];
}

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

function mascotLabel(mascot: Mascot): string {
    const labels: Record<Mascot, string> = {
        black: t('Black cat', 'Mèo đen'),
        orange: t('Orange cat', 'Mèo cam'),
        cat4: t('Gray tabby', 'Mướp xám'),
        calico: t('Calico', 'Tam thể'),
        cat5: t('Siamese', 'Mèo Xiêm'),
        cat6: t('White cat', 'Mèo trắng'),
    };

    return labels[mascot];
}

function message(error: unknown): string {
    const detail = error instanceof Error ? error.message : error;
    if (typeof detail !== 'string') return t('Unable to save changes.', 'Không thể lưu thay đổi.');

    const knownErrors: Record<string, string> = {
        "invalid roster data: use a supported provider, mascot and read-only permissions":
            t('Use a supported provider, avatar and read-only permissions.', 'Hãy dùng provider, avatar được hỗ trợ và quyền chỉ đọc.'),
        "could not access conversation history": t("Unable to access conversation history.", "Không thể truy cập lịch sử hội thoại."),
        "agent runtime is closed": t("Agent runtime is closed.", "Runtime agent đã đóng."),
        "select an existing workspace directory": t("Select an existing workspace folder.", "Hãy chọn thư mục workspace hiện có."),
        "roster item not found": t('Item not found.', 'Không tìm thấy mục này.'),
        "this item still has associated conversations or workspaces":
            t('This item still has associated conversations or workspaces.', 'Mục này vẫn có hội thoại hoặc workspace liên quan.'),
        "this folder is already registered": t('This folder is already registered.', 'Thư mục này đã được đăng ký.'),
        "choose the folder using Clawen's native directory picker":
            t("Choose the folder using Clawen's folder picker.", 'Hãy chọn thư mục bằng hộp thoại chọn thư mục của Clawen.'),
    };

    return knownErrors[detail] ?? detail;
}

function changed(): void {
    window.dispatchEvent(new CustomEvent('clawen:roster-changed'));
}

class RosterDialog {
    private readonly dialog: HTMLElement;
    private readonly modal?: HTMLDialogElement;
    private readonly title = element('h2');
    private readonly subtitle = element('p', 'roster-subtitle');
    private readonly body = element('div', 'roster-body');
    private readonly error = element('p', 'roster-error');
    private mode: Mode = 'agents';
    private revision = 0;
    private busy = false;

    constructor(private readonly binding: RosterBinding, host?: HTMLElement, private readonly leave?: () => void) {
        this.modal = host ? undefined : element('dialog', 'roster-dialog');
        this.dialog = this.modal || element('section', 'roster-dialog roster-inline');
        const header = element('header', 'roster-header');
        const heading = element('div', 'roster-heading');
        this.subtitle.hidden = true;
        heading.append(this.title, this.subtitle);
        header.append(heading);
        if (this.modal) header.append(iconButton(t('Close', 'Đóng'), 'close', () => this.close(), true));

        this.error.setAttribute('role', 'alert');
        this.dialog.append(header, this.error, this.body);
        this.modal?.addEventListener('close', () => {
            if (this.modal?.open) return;

            this.revision++;
            this.body.replaceChildren();
        });
        (host || document.body).append(this.dialog);
    }

    open(mode: Mode, agentId?: string): void {
        this.mode = mode;
        this.title.textContent = titleFor(mode);
        this.dialog.setAttribute('aria-label', titleFor(mode));
        if (this.modal && !this.modal.open) this.modal.showModal();
        void this.refresh(agentId);
    }

    private close(): void {
        if (this.modal) this.modal.close();
        else this.leave?.();
    }

    private async refresh(agentId?: string): Promise<void> {
        const revision = ++this.revision;
        this.error.textContent = '';
        this.dialog.classList.remove('roster-agent-editor');
        this.subtitle.hidden = true;
        this.title.textContent = titleFor(this.mode);
        this.dialog.setAttribute('aria-label', titleFor(this.mode));
        this.body.replaceChildren(element('p', 'roster-message', t('Loading…', 'Đang tải…')));

        try {
            if (this.mode === 'agents') {
                const agents = await this.binding.ListAgents();
                if (revision !== this.revision) return;
                const agent = agents?.find(item => item.id === agentId);
                if (agent) this.agentForm(agent);
                else this.renderAgents(agents || []);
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
        prompt.append(element('p', '', t(`Delete ${label} from Clawen? Local files and related conversation history will not be deleted.`,
            `Xóa ${label} khỏi Clawen? Tệp trên máy và lịch sử liên quan sẽ không bị xóa.`)));
        prompt.append(button(t('Cancel', 'Hủy'), () => prompt.remove()), button(t('Confirm deletion', 'Xác nhận xóa'), () => void this.act(action)));
        this.body.querySelector('.roster-confirm')?.remove();
        this.body.prepend(prompt);
    }

    private renderAgents(agents: StoredAgent[]): void {
        const list = element('div', 'roster-list');
        list.append(commandButton(t('Create AI agent', 'Tạo AI agent'), 'plus', () => this.agentForm()));
        if (!agents.length) list.append(element('p', 'roster-message', t('No AI agents yet. Create your first agent to start a conversation.', 'Chưa có AI agent. Tạo agent đầu tiên để bắt đầu một hội thoại.')));

        for (const agent of agents) {
            const row = element('article', 'roster-row');
            const image = element('img', 'roster-avatar');
            image.src = 'avatars/' + (MASCOTS.includes(agent.avatar) ? agent.avatar : 'black') + '.png';
            image.alt = '';
            const description = element('div', 'roster-row-text');
            description.append(element('strong', '', agent.name),
                element('small', '', (agent.purpose || t('No purpose set', 'Chưa đặt mục đích')) + ' · ' + (agent.provider || t('No provider selected', 'Chưa chọn provider'))));
            if (agent.legacy) description.append(element('small', 'roster-muted', t('Imported from previous conversations', 'Nhập từ hội thoại cũ')));
            const actions = element('div', 'roster-actions');
            actions.append(iconButton(t('Open conversation', 'Mở hội thoại'), 'open', () => this.openAgent(agent)),
                iconButton(t('Edit', 'Sửa'), 'edit', () => this.agentForm(agent), true),
                iconButton(t('Delete', 'Xóa'), 'delete', () => this.confirmDelete(agent.name, () => this.binding.DeleteAgent(agent.id)), true));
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
            { value: '', label: t('Not configured', 'Chưa cấu hình') },
            { value: 'codex', label: 'Codex' },
            { value: 'claude', label: 'Claude Code' },
        ], agent?.provider);

        let avatar: Mascot = agent && MASCOTS.includes(agent.avatar) ? agent.avatar : 'black';
        const tiles = element('div', 'roster-mascots');
        tiles.setAttribute('role', 'group');
        tiles.setAttribute('aria-label', t('Choose avatar', 'Chọn avatar'));

        for (const mascot of MASCOTS) {
            const tile = button('', () => {
                avatar = mascot;
                for (const item of tiles.querySelectorAll('button')) {
                    item.setAttribute('aria-pressed', String(item.dataset.mascot === avatar));
                }
            });
            const label = mascotLabel(mascot);
            tile.dataset.mascot = mascot;
            tile.setAttribute('aria-label', label);
            tile.title = label;
            tile.setAttribute('aria-pressed', String(mascot === avatar));
            const image = element('img');
            image.src = 'avatars/' + mascot + '.png';
            image.alt = '';
            tile.append(image);
            tiles.append(tile);
        }

        const title = agent ? t('Edit AI agent', 'Sửa AI agent') : t('Create AI agent', 'Tạo AI agent');
        const submitLabel = agent ? t('Save changes', 'Lưu thay đổi') : t('Create agent', 'Tạo agent');
        const save = async () => {
            const input: AgentInput = {
                name: name.value, avatar, purpose: purpose.value, persona: persona.value,
                provider: provider.value, permissionMode: 'read-only',
            };
            return agent ? this.binding.UpdateAgent(agent.id, input) : this.binding.CreateAgent(input);
        };
        const form = this.form(title, save, undefined, submitLabel);

        name.placeholder = t('e.g. Research assistant', 'VD: Trợ lý nghiên cứu');
        purpose.rows = 2;
        purpose.placeholder = t('What should this agent help with?', 'Agent này sẽ phụ trách việc gì?');
        persona.placeholder = t('How should it approach its work?', 'Agent nên làm việc theo cách nào?');

        const avatarField = element('div', 'roster-avatar-field');
        avatarField.append(element('span', 'roster-field-title', t('Avatar', 'Ảnh đại diện')), tiles);

        const providerField = element('div', 'roster-provider-field');
        const providerLabel = labeled('Provider', provider);
        providerLabel.classList.add('roster-provider-select');
        const policy = element('div', 'roster-policy');
        const permissionCopy = element('div');
        const permissionHint = element('p');
        const describePermission = () => {
            permissionHint.textContent = permissionDescription(provider.value);
        };
        provider.addEventListener('change', describePermission);
        describePermission();
        permissionCopy.append(
            element('strong', '', t('Read-only access', 'Quyền chỉ đọc')),
            permissionHint,
            element('p', '', permissionLimit()),
        );
        policy.append(icon('lock'), permissionCopy);
        providerField.append(providerLabel, policy);

        const fields = element('div', 'roster-fields');
        fields.append(
            labeled(t('AI agent name', 'Tên AI agent'), name),
            avatarField,
            labeled(t('Purpose', 'Mục đích'), purpose),
            labeled(t('Persona / working style', 'Persona / phong cách làm việc'), persona),
            providerField,
        );
        form.prepend(fields);

        this.dialog.classList.add('roster-agent-editor');
        this.subtitle.textContent = t('Choose an avatar, define a role, and connect a provider.', 'Chọn ảnh đại diện, xác định vai trò và kết nối provider.');
        this.subtitle.hidden = false;
        this.body.replaceChildren(form);
        name.focus();
    }

    private form(
        title: string, save: () => Promise<unknown>, after?: () => void, submitLabel = t('Save', 'Lưu'),
    ): HTMLFormElement {
        const form = element('form', 'roster-form');
        this.title.textContent = title;
        this.dialog.setAttribute('aria-label', title);
        const actions = element('div', 'roster-form-actions');
        const submit = element('button', 'roster-primary', submitLabel);
        submit.type = 'submit';
        actions.append(button(t('Back', 'Quay lại'), () => void this.refresh()), submit);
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
        path.setAttribute('aria-label', t('Local folder', 'Thư mục trên máy'));
        path.placeholder = t('No folder selected', 'Chưa chọn thư mục');
        const wrapper = element('div', 'roster-folder');
        const picker = iconButton(t('Choose folder…', 'Chọn thư mục…'), 'folder', () => {
            picker.disabled = true;
            this.error.textContent = '';
            void this.binding.PickWorkspace().then(picked => {
                if (picked) path.value = picked;
            }).catch(error => this.error.textContent = message(error)).finally(() => picker.disabled = false);
        });
        wrapper.append(path, picker);
        return { wrapper: labeled(t('Local folder', 'Thư mục trên máy'), wrapper), path };
    }

    private renderProjects(projects: StoredProject[], workspaces: StoredWorkspace[]): void {
        const list = element('div', 'roster-list');
        const commands = element('div', 'roster-commands');
        commands.append(commandButton(t('Create project', 'Tạo dự án'), 'plus', () => this.projectForm()),
            commandButton(t('Add folder', 'Thêm thư mục'), 'folder', () => this.workspaceForm(projects)));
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
            list.append(element('p', 'roster-message', t('No folders yet. Choose a local folder or create a project to get started.', 'Chưa có thư mục. Chọn thư mục trên máy hoặc tạo dự án để bắt đầu.')));
        }

        for (const project of projects) {
            const wrapper = element('section', 'roster-project');
            const row = element('article', 'roster-row');
            const description = element('div', 'roster-row-text');
            description.append(element('strong', '', project.name), element('small', '', project.rootDir));
            if (project.description) description.append(element('small', '', project.description));
            const actions = element('div', 'roster-actions');
            actions.append(iconButton(t('Add workspace', 'Thêm workspace'), 'plus', () => this.workspaceForm(projects, undefined, project.id), true),
                iconButton(t('Edit', 'Sửa'), 'edit', () => this.projectForm(project), true),
                iconButton(t('Delete', 'Xóa'), 'delete', () => this.confirmDelete(project.name, () => this.binding.DeleteProject(project.id)), true));
            row.append(icon('folder'), description, actions);
            wrapper.append(row);
            const items = byProject.get(project.id) || [];
            if (!items.length) wrapper.append(element('p', 'roster-muted', t('No workspaces in this project yet.', 'Chưa có workspace trong project.')));
            for (const workspace of items) wrapper.append(this.workspaceRow(projects, workspace));
            list.append(wrapper);
        }

        if (standalone.length) {
            list.append(element('h4', '', t('Standalone folders', 'Thư mục độc lập')));
            for (const workspace of standalone) list.append(this.workspaceRow(projects, workspace));
        }

        this.body.replaceChildren(list);
        list.querySelector<HTMLButtonElement>('.roster-command')?.focus();
    }

    private workspaceRow(projects: StoredProject[], workspace: StoredWorkspace): HTMLElement {
        const row = element('article', 'roster-row roster-workspace');
        const description = element('div', 'roster-row-text');
        description.append(element('strong', '', workspace.name), element('small', '', workspace.path));
        if (workspace.legacy) description.append(element('small', 'roster-muted', t('Imported from previous conversations', 'Nhập từ hội thoại cũ')));
        const actions = element('div', 'roster-actions');
        actions.append(iconButton(t('Open', 'Mở'), 'open', () => this.openWorkspace(workspace)),
            iconButton(t('Edit', 'Sửa'), 'edit', () => this.workspaceForm(projects, workspace), true),
            iconButton(t('Delete', 'Xóa'), 'delete', () => this.confirmDelete(workspace.name, () => this.binding.DeleteWorkspace(workspace.id)), true));
        row.append(icon('folder'), description, actions);
        return row;
    }

    private projectForm(project?: StoredProject): void {
        const name = textInput(project?.name);
        name.required = true;
        const description = textarea(project?.description);
        const folder = this.folderField(project?.rootDir || '');
        const form = this.form(project ? t('Edit project', 'Sửa dự án') : t('Create project', 'Tạo dự án'), async () => {
            if (!folder.path.value) throw new Error(t('Choose a project folder.', 'Hãy chọn thư mục project.'));
            const input: ProjectInput = { name: name.value, description: description.value, rootDir: folder.path.value };
            return project ? this.binding.UpdateProject(project.id, input) : this.binding.CreateProject(input);
        });
        const fields = element('div', 'roster-fields');
        fields.append(labeled(t('Project name', 'Tên dự án'), name), labeled(t('Description', 'Mô tả'), description), folder.wrapper,
            element('p', 'roster-muted', t('The root folder will be registered as a project workspace. No files will be moved or copied.', 'Thư mục gốc sẽ được đăng ký thành workspace trong project. Không di chuyển hoặc sao chép tệp.')));
        form.insertBefore(fields, form.lastChild);
        this.body.replaceChildren(form);
        name.focus();
    }

    private workspaceForm(projects: StoredProject[], workspace?: StoredWorkspace, projectId = ''): void {
        const name = textInput(workspace?.name);
        name.placeholder = t('Uses the folder name if left blank', 'Theo tên thư mục nếu để trống');
        const folder = this.folderField(workspace?.path || '');
        const project = select([
            { value: '', label: t('Standalone folder', 'Thư mục độc lập') },
            ...projects.map(item => ({ value: item.id, label: item.name })),
        ], workspace?.projectId || projectId);

        let saved: StoredWorkspace | undefined;
        const choose = this.mode === 'choose';
        const form = this.form(workspace ? t('Edit workspace', 'Sửa workspace') : t('Add workspace', 'Thêm workspace'), async () => {
            if (!folder.path.value) throw new Error(t('Choose a workspace folder.', 'Hãy chọn thư mục workspace.'));
            const input: WorkspaceInput = { name: name.value, path: folder.path.value, projectId: project.value };
            saved = workspace
                ? await this.binding.UpdateWorkspace(workspace.id, input)
                : await this.binding.CreateWorkspace(input);
        }, choose ? () => {
            if (saved) this.openWorkspace(saved);
        } : undefined);
        const fields = element('div', 'roster-fields');
        fields.append(labeled(t('Workspace name', 'Tên workspace'), name), labeled(t('Project', 'Thuộc project'), project), folder.wrapper,
            element('p', 'roster-muted', t('Register an existing folder. Clawen does not create or delete local folders.', 'Đăng ký đường dẫn thư mục hiện có. Clawen không tạo hoặc xóa thư mục trên máy.')));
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

export function mountRosterSettings(host: HTMLElement, mode: 'agents' | 'projects', leave: () => void, agentId?: string): void {
    if (!installedBinding) {
        host.append(element('p', 'roster-message', t('Open Clawen desktop to manage local data.', 'Mở Clawen desktop để quản lý dữ liệu cục bộ.')));
        return;
    }

    new RosterDialog(installedBinding, host, leave).open(mode, agentId);
}
