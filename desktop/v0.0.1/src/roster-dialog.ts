import { translate } from './i18n.js';
import type { TranslationKey } from './translations.js';
import { MASCOTS, safeProjectFolder, projectFolderHint, permissionDescription, permissionLimit, type AgentInput, type Mascot, type ProjectInput, type RosterBinding,
    type AgentRoleCatalog, type StoredAgent, type StoredProject, type StoredWorkspace, type WorkspaceInput,
} from './roster-client.js';

type Mode = 'agents' | 'projects' | 'choose';

function titleFor(mode: Mode): string {
    const titles: Record<Mode, string> = {
        agents: translate('roster_dialog_ai_agents'),
        projects: translate('roster_dialog_projects_and_workspaces'),
        choose: translate('roster_dialog_choose_workspace'),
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
        black: translate('roster_dialog_black_cat'),
        orange: translate('roster_dialog_orange_cat'),
        cat4: translate('roster_dialog_gray_tabby'),
        calico: translate('roster_dialog_calico'),
        cat5: translate('roster_dialog_siamese'),
        cat6: translate('roster_dialog_white_cat'),
    };

    return labels[mascot];
}

const ROLE_LABELS: Record<string, TranslationKey> = {
    general: 'roster_dialog_role_general', lead: 'roster_dialog_role_lead',
    design: 'roster_dialog_role_design', code: 'roster_dialog_role_code',
    research: 'roster_dialog_role_research', qa: 'roster_dialog_role_qa', media: 'roster_dialog_role_media',
};

function roleLabel(id = 'general', fallback?: string): string {
    const labels = ROLE_LABELS[id];
    return labels ? translate(labels) : fallback || id;
}

function roleBadge(id?: string): HTMLElement {
    return element('span', 'roster-role-badge', roleLabel(id));
}

const SKILL_LABELS: Readonly<Record<string, TranslationKey>> = {
    "research": 'roster_dialog_skill_research',
    "analysis": 'roster_dialog_skill_analysis',
    "documentation": 'roster_dialog_skill_documentation',
    "planning": 'roster_dialog_skill_planning',
    "delegation": 'roster_dialog_skill_delegation',
    "synthesis": 'roster_dialog_skill_synthesis',
    "ui-design": 'roster_dialog_skill_ui_design',
    "visual-design": 'roster_dialog_skill_visual_design',
    "prototyping": 'roster_dialog_skill_prototyping',
    "coding": 'roster_dialog_skill_coding',
    "debugging": 'roster_dialog_skill_debugging',
    "testing": 'roster_dialog_skill_testing',
    "architecture": 'roster_dialog_skill_architecture',
    "quality-assurance": 'roster_dialog_skill_quality_assurance',
    "code-review": 'roster_dialog_skill_code_review',
    "video-editing": 'roster_dialog_skill_video_editing',
    "creative-direction": 'roster_dialog_skill_creative_direction',
    "copywriting": 'roster_dialog_skill_copywriting',
};

function roleSkillsEditor(catalog: AgentRoleCatalog, agent?: StoredAgent) {
    const roles = catalog.roles;
    const initial = roles.find(item => item.id === agent?.role) || roles.find(item => item.id === 'general') || roles[0];
    const role = select(roles.map(item => ({ value: item.id, label: roleLabel(item.id, item.label) })), initial.id);
    let active = new Set(agent?.skillIds ?? initial.defaultSkillIds);

    const node = element('section', 'roster-role-skills');
    const group = element('div', 'roster-skills');
    const summary = element('strong');
    const reset = button(translate('roster_dialog_reset_defaults'), resetDefaults);
    reset.classList.add('roster-reset');
    const toolbar = element('div', 'roster-skills-heading');
    toolbar.append(summary, reset);

    function resetDefaults(): void {
        active = new Set(roles.find(item => item.id === role.value)?.defaultSkillIds || []);
        render();
    }

    function render(): void {
        const defaultIds = new Set(roles.find(item => item.id === role.value)?.defaultSkillIds || []);
        const update = () => summary.textContent = translate('roster_dialog_skills_size_enabled', { size: active.size });
        const defaults = element('div', 'roster-skill-grid');
        const others = element('div', 'roster-skill-grid');
        for (const skill of catalog.skills) {
            const label = element('label', 'roster-skill roster-check');
            const checkbox = element('input');
            checkbox.type = 'checkbox';
            checkbox.checked = active.has(skill.id);
            const labelKey = SKILL_LABELS[skill.id];
            const title = labelKey ? translate(labelKey) : skill.label;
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
        additional.append(element('summary', '', translate('roster_dialog_other_skills')), others);
        additional.open = [...active].some(id => !defaultIds.has(id));
        group.replaceChildren(defaults, additional);
        update();
    }

    role.addEventListener('change', resetDefaults);
    render();
    node.append(labeled(translate('roster_dialog_role'), role), element('p', 'roster-muted',
        translate('roster_dialog_changing_role_applies_its_default_skills')), toolbar, group,
        element('p', 'roster-muted', translate('roster_dialog_skills_describe_capabilities_for_task_routing_not')));
    return { node, value: () => ({ role: role.value, skillIds: [...active] }) };
}

function message(error: unknown): string {
    const detail = error instanceof Error ? error.message : error;
    if (typeof detail !== 'string') return translate('roster_dialog_unable_to_save_changes');

    const knownErrors: Record<string, string> = {
        "invalid roster data: use a supported provider, mascot and read-only permissions":
            translate('roster_dialog_use_a_supported_provider_avatar_and_read'),
        "could not access conversation history": translate('roster_dialog_unable_to_access_conversation_history'),
        "agent runtime is closed": translate('roster_dialog_agent_runtime_is_closed'),
        "select an existing workspace directory": translate('roster_dialog_select_an_existing_workspace_folder'),
        "roster item not found": translate('roster_dialog_item_not_found'),
        "this item still has associated conversations or workspaces":
            translate('roster_dialog_this_item_still_has_associated_conversations_or'),
        "this folder is already registered": translate('roster_dialog_this_folder_is_already_registered'),
        "choose the folder using Clawen's native directory picker":
            translate('roster_dialog_choose_the_folder_using_clawen_s_folder'),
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
        if (this.modal) header.append(iconButton(translate('roster_dialog_close'), 'close', () => this.close(), true));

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
        this.body.replaceChildren(element('p', 'roster-message', translate('roster_dialog_loading')));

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
        prompt.append(element('p', '', translate('roster_dialog_delete_label_from_clawen_local_files_and', { label })));
        prompt.append(button(translate('roster_dialog_cancel'), () => prompt.remove()), button(translate('roster_dialog_confirm_deletion'), () => void this.act(action)));
        this.body.querySelector('.roster-confirm')?.remove();
        this.body.prepend(prompt);
    }

    private renderAgents(agents: StoredAgent[]): void {
        const list = element('div', 'roster-list');
        const create = commandButton(translate('roster_dialog_create_ai_agent'), 'plus', () => this.agentForm());
        const toolbar = element('div', 'roster-list-toolbar');
        toolbar.append(element('p', '', translate('roster_dialog_configure_each_agent_s_role_skills_and')), create);
        list.append(toolbar);
        if (!agents.length) list.append(element('p', 'roster-message', translate('roster_dialog_no_ai_agents_yet_create_your_first')));

        for (const agent of agents) {
            const row = element('article', 'roster-row');
            const image = element('img', 'roster-avatar');
            image.src = 'avatars/' + (MASCOTS.includes(agent.avatar) ? agent.avatar : 'black') + '.png';
            image.alt = '';
            const description = element('div', 'roster-row-text');
            const heading = element('div', 'roster-name');
            heading.append(element('strong', '', agent.name), roleBadge(agent.role));
            description.append(heading,
                element('small', '', (agent.purpose || translate('roster_dialog_no_purpose_set')) + ' · ' + (agent.provider || translate('roster_dialog_no_provider_selected'))));
            if (agent.role && agent.skillIds) description.append(element('small', '', translate('roster_dialog_skillidscount_skills_enabled', { skillIdsCount: agent.skillIds.length })));
            if (agent.legacy) description.append(element('small', 'roster-muted', translate('roster_dialog_imported_from_previous_conversations')));
            const actions = element('div', 'roster-actions');
            actions.append(iconButton(translate('roster_dialog_open_conversation'), 'open', () => this.openAgent(agent)),
                iconButton(translate('roster_dialog_edit'), 'edit', () => this.agentForm(agent)),
                iconButton(translate('roster_dialog_delete'), 'delete', () => this.confirmDelete(agent.name, () => this.binding.DeleteAgent(agent.id)), true));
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
            { value: '', label: translate('roster_dialog_not_configured') },
            { value: 'codex', label: 'Codex' },
            { value: 'claude', label: 'Claude Code' },
        ], agent?.provider);

        let avatar: Mascot = agent && MASCOTS.includes(agent.avatar) ? agent.avatar : 'black';
        const tiles = element('div', 'roster-mascots');
        tiles.setAttribute('role', 'group');
        tiles.setAttribute('aria-label', translate('roster_dialog_choose_avatar'));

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
        const title = agent ? translate('roster_dialog_edit_ai_agent') : translate('roster_dialog_create_ai_agent');
        const submitLabel = agent ? translate('roster_dialog_save_changes') : translate('roster_dialog_create_agent');
        const save = async () => {
            const input: AgentInput = {
                name: name.value, avatar, purpose: purpose.value, persona: persona.value,
                provider: provider.value, permissionMode: 'read-only',
                ...skills?.value(),
            };
            return agent ? this.binding.UpdateAgent(agent.id, input) : this.binding.CreateAgent(input);
        };
        const form = this.form(title, save, undefined, submitLabel);

        name.placeholder = translate('roster_dialog_e_g_research_assistant');
        purpose.rows = 2;
        purpose.placeholder = translate('roster_dialog_what_should_this_agent_help_with');
        persona.placeholder = translate('roster_dialog_how_should_it_approach_its_work');

        const avatarField = element('div', 'roster-avatar-field');
        avatarField.append(element('span', 'roster-field-title', translate('roster_dialog_avatar')), tiles);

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
            element('strong', '', translate('roster_dialog_read_only_access')),
            permissionHint,
            element('p', '', permissionLimit()),
        );
        policy.append(icon('lock'), permissionCopy);
        providerField.append(providerLabel, policy);

        const fields = element('div', 'roster-fields');
        fields.append(
            labeled(translate('roster_dialog_ai_agent_name'), name),
            avatarField,
            labeled(translate('roster_dialog_purpose'), purpose),
            labeled(translate('roster_dialog_persona_working_style'), persona),
            providerField,
        );
        if (skills) fields.insertBefore(skills.node, fields.children[2]);
        form.prepend(fields);

        this.dialog.classList.add('roster-agent-editor');
        this.subtitle.textContent = translate('roster_dialog_choose_an_avatar_define_a_role_and');
        this.subtitle.hidden = false;
        this.body.replaceChildren(form);
        name.focus();
    }

    private form(
        title: string, save: () => Promise<unknown>, after?: () => void, submitLabel = translate('roster_dialog_save'),
    ): HTMLFormElement {
        if (!this.modal) this.dialog.classList.add('roster-detail-view');
        const form = element('form', 'roster-form');
        this.title.textContent = title;
        this.dialog.setAttribute('aria-label', title);
        const actions = element('div', 'roster-form-actions');
        const submit = element('button', 'roster-primary', submitLabel);
        submit.type = 'submit';
        actions.append(button(translate('roster_dialog_back'), () => this.teamCoordinator ? this.close() : void this.refresh()), submit);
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
        path.setAttribute('aria-label', translate('roster_dialog_local_folder'));
        path.placeholder = translate('roster_dialog_no_folder_selected');
        const wrapper = element('div', 'roster-folder');
        const picker = iconButton(translate('roster_dialog_choose_folder'), 'folder', () => {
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
        return { wrapper: labeled(translate('roster_dialog_local_folder'), wrapper), path };
    }

    private renderProjects(projects: StoredProject[], workspaces: StoredWorkspace[]): void {
        const list = element('div', 'roster-list');
        const commands = element('div', 'roster-commands');
        commands.append(commandButton(translate('roster_dialog_create_project'), 'plus', () => this.projectForm()),
            commandButton(translate('roster_dialog_add_folder'), 'folder', () => this.workspaceForm(projects)));
        const toolbar = element('div', 'roster-list-toolbar roster-project-toolbar');
        toolbar.append(element('p', '', translate('roster_dialog_choose_who_works_together_in_each_project')), commands);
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
            list.append(element('p', 'roster-message', translate('roster_dialog_no_folders_yet_choose_a_local_folder')));
        }

        for (const project of projects) {
            const wrapper = element('section', 'roster-project');
            const row = element('article', 'roster-row');
            const description = element('div', 'roster-row-text');
            description.append(element('strong', '', project.name), element('small', '', project.rootDir));
            if (project.description) description.append(element('small', '', project.description));
            const actions = element('div', 'roster-actions');
            if (this.binding.ListProjectAgents && this.binding.SetProjectAgents) {
                const team = iconButton(translate('roster_dialog_manage_team'), 'team', () => void this.projectTeam(project));
                team.classList.add('roster-team-action');
                actions.append(team);
            }
            actions.append(iconButton(translate('roster_dialog_add_workspace'), 'plus', () => this.workspaceForm(projects, undefined, project.id), true),
                iconButton(translate('roster_dialog_edit'), 'edit', () => this.projectForm(project), true),
                iconButton(translate('roster_dialog_delete'), 'delete', () => this.confirmDelete(project.name, () => this.binding.DeleteProject(project.id)), true));
            row.append(icon('folder'), description, actions);
            wrapper.append(row);
            if (this.binding.ListProjectAgents && this.binding.SetProjectAgents) {
                const hint = element('p', 'roster-project-team-hint roster-muted', translate('roster_dialog_set_up_this_project_s_team_before'));
                wrapper.append(hint);
            }
            const items = byProject.get(project.id) || [];
            if (!items.length) wrapper.append(element('p', 'roster-muted', translate('roster_dialog_no_workspaces_in_this_project_yet')));
            for (const workspace of items) wrapper.append(this.workspaceRow(projects, workspace));
            list.append(wrapper);
        }

        if (standalone.length) {
            list.append(element('h4', '', translate('roster_dialog_standalone_folders')));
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
        this.body.replaceChildren(element('p', 'roster-message', translate('roster_dialog_loading')));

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
            const form = this.form(translate('roster_dialog_project_team'), async () => {
                if (coordinator && (!configured.some(agent => agent.id === coordinator && selected.has(agent.id)) || configured.filter(agent => selected.has(agent.id)).length < 2)) {
                    throw new Error(translate('roster_dialog_select_the_coordinator_and_at_least_one'));
                }
                if (coordinator) {
                    const workspaces = await this.binding.ListWorkspaces(project.id);
                    targetWorkspace = workspaces?.find(workspace => workspace.path === this.teamWorkspacePath)
                        || workspaces?.find(workspace => workspace.path === project.rootDir);
                    if (!targetWorkspace) throw new Error(translate('roster_dialog_the_project_folder_is_unavailable'));
                }
                await setProjectAgents.call(this.binding, project.id, [...selected]);
            }, coordinator ? () => {
                if (targetWorkspace) this.openWorkspace(targetWorkspace, coordinator);
            } : undefined, coordinator ? translate('roster_dialog_save_return_to_chat') : translate('roster_dialog_save_team'));
            const fields = element('div', 'roster-team');
            const summary = element('p', 'roster-muted');
            const readiness = element('p', 'roster-team-readiness');
            const update = () => {
                summary.textContent = translate('roster_dialog_size_selected', { size: selected.size });
                const configuredCount = configured.filter(agent => selected.has(agent.id)).length;
                readiness.textContent = configuredCount < 2
                    ? translate('roster_dialog_choose_at_least_two_agents_with_providers')
                    : translate('roster_dialog_team_selected_save_open_the_project_workspace');
            };
            update();
            fields.append(element('h4', '', project.name), element('p', 'roster-muted',
                coordinator ? translate('roster_dialog_choose_teammates_for_this_chat_your_current')
                    : translate('roster_dialog_choose_the_agents_that_can_collaborate_in')), summary);

            if (!agents?.length) {
                fields.append(element('p', 'roster-message', translate('roster_dialog_no_agents_yet_create_agents_in_ai')));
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
                content.append(heading, element('small', '', agent.provider || translate('roster_dialog_no_provider_selected')));
                item.append(checkbox, image, content);
                fields.append(item);
            }

            fields.append(readiness);
            form.prepend(fields);
            this.body.replaceChildren(form);
        } catch (error) {
            if (revision !== this.revision) return;
            this.body.replaceChildren(button(translate('roster_dialog_back'), () => void this.refresh()));
            this.error.textContent = message(error);
        }
    }

    private workspaceRow(projects: StoredProject[], workspace: StoredWorkspace): HTMLElement {
        const row = element('article', 'roster-row roster-workspace');
        const description = element('div', 'roster-row-text');
        description.append(element('strong', '', workspace.name), element('small', '', workspace.path));
        if (workspace.legacy) description.append(element('small', 'roster-muted', translate('roster_dialog_imported_from_previous_conversations')));
        const actions = element('div', 'roster-actions');
        actions.append(iconButton(translate('roster_dialog_open'), 'open', () => this.openWorkspace(workspace)),
            iconButton(translate('roster_dialog_edit'), 'edit', () => this.workspaceForm(projects, workspace), true),
            iconButton(translate('roster_dialog_delete'), 'delete', () => this.confirmDelete(workspace.name, () => this.binding.DeleteWorkspace(workspace.id)), true));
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
        const form = this.form(project ? translate('roster_dialog_edit_project') : translate('roster_dialog_create_project'), async () => {
            if (!folder.path.value) throw new Error(translate('roster_dialog_choose_a_project_folder'));
            if (!safeProjectFolder(folder.path.value)) throw new Error(projectFolderHint());
            const input: ProjectInput = { name: name.value, description: description.value, rootDir: folder.path.value };
            saved = project ? await this.binding.UpdateProject(project.id, input) : await this.binding.CreateProject(input);
        }, assignTeam ? () => void this.projectTeam(saved) : undefined,
        assignTeam ? translate('roster_dialog_create_and_choose_team') : translate('roster_dialog_save'));
        const fields = element('div', 'roster-fields');
        fields.append(labeled(translate('roster_dialog_project_name'), name), labeled(translate('roster_dialog_description'), description), folder.wrapper,
            element('p', 'roster-muted', translate('roster_dialog_choose_the_actual_project_folder_not_hidden')));
        form.insertBefore(fields, form.lastChild);
        this.body.replaceChildren(form);
        name.focus();
    }

    private workspaceForm(projects: StoredProject[], workspace?: StoredWorkspace, projectId = ''): void {
        const name = textInput(workspace?.name);
        name.placeholder = translate('roster_dialog_uses_the_folder_name_if_left_blank');
        const folder = this.folderField(workspace?.path || '');
        const project = select([
            { value: '', label: translate('roster_dialog_standalone_folder') },
            ...projects.map(item => ({ value: item.id, label: item.name })),
        ], workspace?.projectId || projectId);

        let saved: StoredWorkspace | undefined;
        const choose = this.mode === 'choose';
        const form = this.form(workspace ? translate('roster_dialog_edit_workspace') : translate('roster_dialog_add_workspace'), async () => {
            if (!folder.path.value) throw new Error(translate('roster_dialog_choose_a_workspace_folder'));
            const input: WorkspaceInput = { name: name.value, path: folder.path.value, projectId: project.value };
            saved = workspace
                ? await this.binding.UpdateWorkspace(workspace.id, input)
                : await this.binding.CreateWorkspace(input);
        }, choose ? () => {
            if (saved) this.openWorkspace(saved);
        } : undefined);
        const fields = element('div', 'roster-fields');
        fields.append(labeled(translate('roster_dialog_workspace_name'), name), labeled(translate('roster_dialog_project'), project), folder.wrapper,
            element('p', 'roster-muted', translate('roster_dialog_register_an_existing_folder_clawen_does_not')));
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
        host.append(element('p', 'roster-message', translate('roster_dialog_open_clawen_desktop_to_manage_local_data')));
        return;
    }

    new RosterDialog(installedBinding, host, leave).open(mode, agentId, projectId, projectFolder);
}
