import { t } from './i18n.js';
import { MASCOTS, safeProjectFolder, projectFolderHint, permissionDescription, permissionLimit, type AgentInput, type Mascot, type ProjectInput, type RosterBinding,
    type AgentRoleCatalog, type StoredAgent, type StoredProject, type StoredWorkspace, type WorkspaceInput,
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
    team: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M18 8a3 3 0 0 1 0 6M22 21v-2a4 4 0 0 0-3-4M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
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

const ROLE_LABELS: Record<string, [string, string]> = {
    general: ['General', 'Đa năng'], lead: ['Planning', 'Lập kế hoạch'],
    design: ['Design', 'Thiết kế'], code: ['Code', 'Lập trình'],
    research: ['Research', 'Nghiên cứu'], qa: ['QA', 'Kiểm thử'], media: ['Media', 'Truyền thông'],
};

function roleLabel(id = 'general', fallback?: string): string {
    const labels = ROLE_LABELS[id];
    return labels ? t(...labels) : fallback || id;
}

function roleBadge(id?: string): HTMLElement {
    return element('span', 'roster-role-badge', roleLabel(id));
}

const VI_SKILLS: Record<string, string> = {
    research: 'Nghiên cứu', analysis: 'Phân tích', documentation: 'Tài liệu',
    planning: 'Lập kế hoạch', delegation: 'Phân công', synthesis: 'Tổng hợp',
    'ui-design': 'Thiết kế UI', 'visual-design': 'Thiết kế hình ảnh', prototyping: 'Prototype',
    coding: 'Lập trình', debugging: 'Gỡ lỗi', testing: 'Kiểm thử', architecture: 'Kiến trúc',
    'quality-assurance': 'Đảm bảo chất lượng', 'code-review': 'Review code',
    'video-editing': 'Biên tập video', 'creative-direction': 'Định hướng sáng tạo', copywriting: 'Viết nội dung',
};

function roleSkillsEditor(catalog: AgentRoleCatalog, agent?: StoredAgent) {
    const roles = catalog.roles;
    const initial = roles.find(item => item.id === agent?.role) || roles.find(item => item.id === 'general') || roles[0];
    const role = select(roles.map(item => ({ value: item.id, label: roleLabel(item.id, item.label) })), initial.id);
    let active = new Set(agent?.skillIds ?? initial.defaultSkillIds);

    const node = element('section', 'roster-role-skills');
    const group = element('div', 'roster-skills');
    const summary = element('strong');
    const reset = button(t('Reset defaults', 'Khôi phục mặc định'), resetDefaults);
    reset.classList.add('roster-reset');
    const toolbar = element('div', 'roster-skills-heading');
    toolbar.append(summary, reset);

    function resetDefaults(): void {
        active = new Set(roles.find(item => item.id === role.value)?.defaultSkillIds || []);
        render();
    }

    function render(): void {
        const defaultIds = new Set(roles.find(item => item.id === role.value)?.defaultSkillIds || []);
        const update = () => summary.textContent = t(`Skills · ${active.size} enabled`, `Kỹ năng · ${active.size} đã bật`);
        const defaults = element('div', 'roster-skill-grid');
        const others = element('div', 'roster-skill-grid');
        for (const skill of catalog.skills) {
            const label = element('label', 'roster-skill roster-check');
            const checkbox = element('input');
            checkbox.type = 'checkbox';
            checkbox.checked = active.has(skill.id);
            const title = t(skill.label, VI_SKILLS[skill.id] || skill.label);
            checkbox.setAttribute('aria-label', title);
            checkbox.addEventListener('change', () => {
                if (checkbox.checked) active.add(skill.id);
                else active.delete(skill.id);
                update();
            });
            label.title = skill.description;
            label.append(checkbox, element('span', '', title));
            (defaultIds.has(skill.id) ? defaults : others).append(label);
        }

        const additional = element('details', 'roster-skill-extra');
        additional.append(element('summary', '', t('Other skills', 'Kỹ năng khác')), others);
        additional.open = [...active].some(id => !defaultIds.has(id));
        group.replaceChildren(defaults, additional);
        update();
    }

    role.addEventListener('change', resetDefaults);
    render();
    node.append(labeled(t('Role', 'Vai trò'), role), element('p', 'roster-muted',
        t('Changing role applies its default skills.', 'Đổi vai trò sẽ áp dụng bộ kỹ năng mặc định.')), toolbar, group,
        element('p', 'roster-muted', t('Skills describe capabilities for task routing, not authority or tool access. Every agent can coordinate a chat.',
            'Kỹ năng mô tả năng lực phân công, không phải cấp bậc hay quyền công cụ. Mọi agent đều có thể điều phối hội thoại.')));
    return { node, value: () => ({ role: role.value, skillIds: [...active] }) };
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
    private teamCoordinator?: string;
    private teamWorkspacePath?: string;
    private readonly dialog: HTMLElement;
    private readonly modal?: HTMLDialogElement;
    private readonly title = element('h2');
    private readonly subtitle = element('p', 'roster-subtitle');
    private readonly body = element('div', 'roster-body');
    private readonly error = element('p', 'roster-error');
    private mode: Mode = 'agents';
    private revision = 0;
    private busy = false;
    private catalog?: AgentRoleCatalog;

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

    open(mode: Mode, agentId?: string, projectId?: string, projectFolder?: string): void {
        this.mode = mode;
        this.teamCoordinator = mode === 'projects' ? agentId : undefined;
        this.teamWorkspacePath = this.teamCoordinator ? projectFolder : undefined;
        this.title.textContent = titleFor(mode);
        this.dialog.setAttribute('aria-label', titleFor(mode));
        if (this.modal && !this.modal.open) this.modal.showModal();
        void this.refresh(agentId, projectId, projectFolder);
    }

    private close(): void {
        if (this.modal) this.modal.close();
        else this.leave?.();
    }

    private async refresh(agentId?: string, projectId?: string, projectFolder?: string): Promise<void> {
        const revision = ++this.revision;
        this.error.textContent = '';
        this.dialog.classList.remove('roster-agent-editor', 'roster-detail-view');
        this.subtitle.hidden = true;
        this.title.textContent = titleFor(this.mode);
        this.dialog.setAttribute('aria-label', titleFor(this.mode));
        this.body.replaceChildren(element('p', 'roster-message', t('Loading…', 'Đang tải…')));

        try {
            if (this.mode === 'agents') {
                const [agents, catalog] = await Promise.all([
                    this.binding.ListAgents(), this.binding.ListAgentRoleCatalog?.(),
                ]);
                if (revision !== this.revision) return;
                this.catalog = catalog;
                const agent = agents?.find(item => item.id === agentId);
                if (agent) this.agentForm(agent);
                else this.renderAgents(agents || []);
                return;
            }

            const [projects, workspaces] = await Promise.all([
                this.binding.ListProjects(), this.binding.ListWorkspaces(''),
            ]);
            if (revision !== this.revision) return;
            const project = projects?.find(item => item.id === projectId || item.rootDir === projectFolder);
            if (!project && (projectFolder || this.teamCoordinator)) {
                if (projectFolder && !safeProjectFolder(projectFolder)) throw new Error(projectFolderHint());
                this.projectForm(undefined, projectFolder || '');
                return;
            }
            if (project && this.binding.ListProjectAgents && this.binding.SetProjectAgents) {
                await this.projectTeam(project);
                return;
            }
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

    private openWorkspace(workspace: StoredWorkspace, coordinator?: string): void {
        this.close();
        window.dispatchEvent(new CustomEvent('clawen:workspace-open', {
            detail: { id: workspace.id, path: workspace.path, projectId: workspace.projectId, coordinator },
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
        const create = commandButton(t('Create AI agent', 'Tạo AI agent'), 'plus', () => this.agentForm());
        const toolbar = element('div', 'roster-list-toolbar');
        toolbar.append(element('p', '', t('Configure each agent’s role, skills and AI provider.', 'Thiết lập vai trò, kỹ năng và provider AI riêng cho từng agent.')), create);
        list.append(toolbar);
        if (!agents.length) list.append(element('p', 'roster-message', t('No AI agents yet. Create your first agent to start a conversation.', 'Chưa có AI agent. Tạo agent đầu tiên để bắt đầu một hội thoại.')));

        for (const agent of agents) {
            const row = element('article', 'roster-row');
            const image = element('img', 'roster-avatar');
            image.src = 'avatars/' + (MASCOTS.includes(agent.avatar) ? agent.avatar : 'black') + '.png';
            image.alt = '';
            const description = element('div', 'roster-row-text');
            const heading = element('div', 'roster-name');
            heading.append(element('strong', '', agent.name), roleBadge(agent.role));
            description.append(heading,
                element('small', '', (agent.purpose || t('No purpose set', 'Chưa đặt mục đích')) + ' · ' + (agent.provider || t('No provider selected', 'Chưa chọn provider'))));
            if (agent.role && agent.skillIds) description.append(element('small', '', t(
                `${agent.skillIds.length} skills enabled`, `${agent.skillIds.length} kỹ năng đã bật`)));
            if (agent.legacy) description.append(element('small', 'roster-muted', t('Imported from previous conversations', 'Nhập từ hội thoại cũ')));
            const actions = element('div', 'roster-actions');
            actions.append(iconButton(t('Open conversation', 'Mở hội thoại'), 'open', () => this.openAgent(agent)),
                iconButton(t('Edit', 'Sửa'), 'edit', () => this.agentForm(agent)),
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

        const skills = this.catalog?.roles.length ? roleSkillsEditor(this.catalog, agent) : undefined;
        const title = agent ? t('Edit AI agent', 'Sửa AI agent') : t('Create AI agent', 'Tạo AI agent');
        const submitLabel = agent ? t('Save changes', 'Lưu thay đổi') : t('Create agent', 'Tạo agent');
        const save = async () => {
            const input: AgentInput = {
                name: name.value, avatar, purpose: purpose.value, persona: persona.value,
                provider: provider.value, permissionMode: 'read-only',
                ...skills?.value(),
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
        if (skills) fields.insertBefore(skills.node, fields.children[2]);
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
        if (!this.modal) this.dialog.classList.add('roster-detail-view');
        const form = element('form', 'roster-form');
        this.title.textContent = title;
        this.dialog.setAttribute('aria-label', title);
        const actions = element('div', 'roster-form-actions');
        const submit = element('button', 'roster-primary', submitLabel);
        submit.type = 'submit';
        actions.append(button(t('Back', 'Quay lại'), () => this.teamCoordinator ? this.close() : void this.refresh()), submit);
        form.append(actions);
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (form.reportValidity()) void this.act(save, after);
        });
        return form;
    }

    private folderField(value: string, onPick?: (path: string) => void): { wrapper: HTMLElement; path: HTMLInputElement } {
        const path = textInput(value, 32768);
        path.readOnly = true;
        path.setAttribute('aria-label', t('Local folder', 'Thư mục trên máy'));
        path.placeholder = t('No folder selected', 'Chưa chọn thư mục');
        const wrapper = element('div', 'roster-folder');
        const picker = iconButton(t('Choose folder…', 'Chọn thư mục…'), 'folder', () => {
            picker.disabled = true;
            this.error.textContent = '';
            void this.binding.PickWorkspace().then(picked => {
                if (picked) {
                    path.value = picked;
                    onPick?.(picked);
                }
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
        const toolbar = element('div', 'roster-list-toolbar roster-project-toolbar');
        toolbar.append(element('p', '', t('Choose who works together in each project, then start a chat using that workspace.',
            'Chọn đội ngũ cho từng dự án, rồi mở hội thoại trong workspace đó.')), commands);
        list.append(toolbar);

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
            if (this.binding.ListProjectAgents && this.binding.SetProjectAgents) {
                const team = iconButton(t('Manage team', 'Quản lý đội ngũ'), 'team', () => void this.projectTeam(project));
                team.classList.add('roster-team-action');
                actions.append(team);
            }
            actions.append(iconButton(t('Add workspace', 'Thêm workspace'), 'plus', () => this.workspaceForm(projects, undefined, project.id), true),
                iconButton(t('Edit', 'Sửa'), 'edit', () => this.projectForm(project), true),
                iconButton(t('Delete', 'Xóa'), 'delete', () => this.confirmDelete(project.name, () => this.binding.DeleteProject(project.id)), true));
            row.append(icon('folder'), description, actions);
            wrapper.append(row);
            if (this.binding.ListProjectAgents && this.binding.SetProjectAgents) {
                const hint = element('p', 'roster-project-team-hint roster-muted', t('Set up this project’s team before asking a lead to delegate.',
                    'Thiết lập đội ngũ cho dự án trước khi yêu cầu trưởng nhóm phân công.'));
                wrapper.append(hint);
            }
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

    private async projectTeam(project: StoredProject): Promise<void> {
        const listProjectAgents = this.binding.ListProjectAgents;
        const setProjectAgents = this.binding.SetProjectAgents;
        if (!listProjectAgents || !setProjectAgents) return;

        const revision = ++this.revision;
        this.error.textContent = '';
        this.body.replaceChildren(element('p', 'roster-message', t('Loading…', 'Đang tải…')));

        try {
            const [agents, members] = await Promise.all([
                this.binding.ListAgents(), listProjectAgents.call(this.binding, project.id),
            ]);
            if (revision !== this.revision) return;

            const selected = new Set((members || []).map(agent => agent.id));
            const configured = (agents || []).filter(agent => agent.provider && !agent.legacy);
            const coordinator = this.teamCoordinator;
            if (coordinator) {
                if (!selected.size) {
                    const teammate = configured.find(agent => agent.id !== coordinator);
                    if (teammate) selected.add(teammate.id);
                }
                selected.add(coordinator);
            }

            let targetWorkspace: StoredWorkspace | undefined;
            const form = this.form(t('Project team', 'Đội ngũ dự án'), async () => {
                if (coordinator && (!configured.some(agent => agent.id === coordinator && selected.has(agent.id)) || configured.filter(agent => selected.has(agent.id)).length < 2)) {
                    throw new Error(t('Select the coordinator and at least one configured teammate.', 'Chọn agent điều phối và ít nhất một agent đã cấu hình.'));
                }
                if (coordinator) {
                    const workspaces = await this.binding.ListWorkspaces(project.id);
                    targetWorkspace = workspaces?.find(workspace => workspace.path === this.teamWorkspacePath)
                        || workspaces?.find(workspace => workspace.path === project.rootDir);
                    if (!targetWorkspace) throw new Error(t('The project folder is unavailable.', 'Không tìm thấy thư mục dự án.'));
                }
                await setProjectAgents.call(this.binding, project.id, [...selected]);
            }, coordinator ? () => {
                if (targetWorkspace) this.openWorkspace(targetWorkspace, coordinator);
            } : undefined, coordinator ? t('Save & return to chat', 'Lưu và quay lại chat') : t('Save team', 'Lưu đội ngũ'));
            const fields = element('div', 'roster-team');
            const summary = element('p', 'roster-muted');
            const readiness = element('p', 'roster-team-readiness');
            const update = () => {
                summary.textContent = t(`${selected.size} selected`, `Đã chọn ${selected.size}`);
                const configuredCount = configured.filter(agent => selected.has(agent.id)).length;
                readiness.textContent = configuredCount < 2
                    ? t('Choose at least two agents with providers.', 'Chọn ít nhất hai agent có provider.')
                    : t('Team selected. Save, open the project workspace and chat with any member.', 'Đã chọn đội ngũ. Lưu, mở workspace dự án rồi chat với agent bất kỳ.');
            };
            update();
            fields.append(element('h4', '', project.name), element('p', 'roster-muted',
                coordinator ? t('Choose teammates for this chat. Your current agent will coordinate the work.', 'Chọn đồng đội cho hội thoại này. Agent hiện tại sẽ điều phối công việc.')
                    : t('Choose the agents that can collaborate in this project. The active chat agent coordinates each session.',
                        'Chọn các agent được cộng tác trong dự án này. Agent trong hội thoại hiện tại điều phối phiên đó.')), summary);

            if (!agents?.length) {
                fields.append(element('p', 'roster-message', t('No agents yet. Create agents in AI settings, then return here.',
                    'Chưa có agent. Tạo agent trong cài đặt AI, sau đó quay lại đây.')));
            }

            for (const agent of agents || []) {
                const item = element('label', 'roster-member roster-check');
                const checkbox = element('input');
                checkbox.type = 'checkbox';
                checkbox.checked = selected.has(agent.id);
                checkbox.disabled = agent.id === coordinator;
                checkbox.setAttribute('aria-label', agent.name);
                checkbox.addEventListener('change', () => {
                    if (checkbox.checked) selected.add(agent.id);
                    else selected.delete(agent.id);
                    update();
                });
                const image = element('img', 'roster-avatar');
                image.src = 'avatars/' + (MASCOTS.includes(agent.avatar) ? agent.avatar : 'black') + '.png';
                image.alt = '';
                const content = element('div', 'roster-row-text');
                const heading = element('div', 'roster-name');
                heading.append(element('strong', '', agent.name), roleBadge(agent.role));
                content.append(heading, element('small', '', agent.provider || t('No provider selected', 'Chưa chọn provider')));
                item.append(checkbox, image, content);
                fields.append(item);
            }

            fields.append(readiness);
            form.prepend(fields);
            this.body.replaceChildren(form);
        } catch (error) {
            if (revision !== this.revision) return;
            this.body.replaceChildren(button(t('Back', 'Quay lại'), () => void this.refresh()));
            this.error.textContent = message(error);
        }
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

    private projectForm(project?: StoredProject, projectFolder = ''): void {
        const initialName = projectFolder.split(/[\\/]/).filter(Boolean).pop() || '';
        const name = textInput(project?.name || initialName);
        name.required = true;
        const description = textarea(project?.description);
        const folder = this.folderField(project?.rootDir || projectFolder, path => {
            if (!name.value.trim()) name.value = path.split(/[\\/]/).filter(Boolean).pop() || '';
        });
        let saved: StoredProject;
        const assignTeam = !project && !!this.binding.ListProjectAgents && !!this.binding.SetProjectAgents;
        const form = this.form(project ? t('Edit project', 'Sửa dự án') : t('Create project', 'Tạo dự án'), async () => {
            if (!folder.path.value) throw new Error(t('Choose a project folder.', 'Hãy chọn thư mục project.'));
            if (!safeProjectFolder(folder.path.value)) throw new Error(projectFolderHint());
            const input: ProjectInput = { name: name.value, description: description.value, rootDir: folder.path.value };
            saved = project ? await this.binding.UpdateProject(project.id, input) : await this.binding.CreateProject(input);
        }, assignTeam ? () => void this.projectTeam(saved) : undefined,
        assignTeam ? t('Create and choose team', 'Tạo và chọn đội ngũ') : t('Save', 'Lưu'));
        const fields = element('div', 'roster-fields');
        fields.append(labeled(t('Project name', 'Tên dự án'), name), labeled(t('Description', 'Mô tả'), description), folder.wrapper,
            element('p', 'roster-muted', t('Choose the actual project folder, not hidden settings or credential folders. Its root becomes a workspace; no files are moved.', 'Chọn thư mục dự án thật, không chọn thư mục cấu hình ẩn hoặc chứa thông tin xác thực. Thư mục gốc sẽ thành workspace; không di chuyển tệp.')));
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
    function manage(event: Event, section: 'agents' | 'projects'): void {
        const detail = (event as CustomEvent<{ agentId?: string; projectId?: string; projectFolder?: string }>).detail;
        if (document.getElementById('providerSettingsPage')) {
            window.dispatchEvent(new CustomEvent('clawen:open-settings', { detail: { ...detail, section } }));
            return;
        }

        dialog.open(section, detail?.agentId, detail?.projectId, detail?.projectFolder);
    }

    window.addEventListener('clawen:manage-agents', event => manage(event, 'agents'));
    window.addEventListener('clawen:manage-projects', event => manage(event, 'projects'));
    window.addEventListener('clawen:choose-workspace', () => dialog.open('choose'));
}

export function mountRosterSettings(host: HTMLElement, mode: 'agents' | 'projects', leave: () => void, agentId?: string, projectId?: string, projectFolder?: string): void {
    if (!installedBinding) {
        host.append(element('p', 'roster-message', t('Open Clawen desktop to manage local data.', 'Mở Clawen desktop để quản lý dữ liệu cục bộ.')));
        return;
    }

    new RosterDialog(installedBinding, host, leave).open(mode, agentId, projectId, projectFolder);
}
