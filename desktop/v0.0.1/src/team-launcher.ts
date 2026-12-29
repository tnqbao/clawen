import { t } from './i18n.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import { errorText } from './runtime-client.js';
import { safeProjectFolder, projectFolderHint, type StoredAgent, type StoredWorkspace } from './roster-client.js';
import { agentAvailable, eligibleCoordinator, eligibleWorker, eligibleProjectWorkspaces, workspaceName, type TeamRoster } from './team-form.js';
import { providerMark } from './provider-mark.js';

export class TeamLauncher {
    readonly element = node('section', 'team-launch');
    private readonly workspace = node('select', 'team-select');
    private readonly workspaceField = node('label', 'team-field');
    private readonly intro = node('header', 'team-launch-intro');
    private readonly folderAction = button(t('Open project folder', 'Mở thư mục dự án'), 'team-action team-open-folder');
    private readonly folderError = node('p', 'team-folder-error');
    private readonly empty = node('div', 'team-project-empty');
    private readonly advanced = node('details', 'team-launch-advanced');
    private availableWorkspaces: StoredWorkspace[] = [];
    private picking = false;
    private readonly leads = node('div', 'team-launch-leads');
    private readonly leadHeading = node('h3', '', t('Who should coordinate?', 'Ai điều phối phiên này?'));
    private readonly guidance = node('p', 'team-launch-guidance');
    private readonly settings = button('', 'team-action');
    private readonly start = button(t('Open agent chat', 'Mở chat agent'), 'team-action primary');
    private roster: TeamRoster = { agents: [], projects: [], workspaces: [], providers: [] };
    private members: StoredAgent[] = [];
    private chosenLead = '';
    private revision = 0;
    private error = '';
    private loading = false;

    constructor(
        private readonly listMembers: (projectId: string) => Promise<StoredAgent[]>,
        private readonly open: (workspace: StoredWorkspace, leadId: string) => void,
        manual: () => void,
        private readonly pickFolder: () => Promise<string>,
    ) {
        this.workspace.id = 'teamLaunchWorkspace';
        this.intro.append(node('h2', '', t('Start a team task', 'Bắt đầu tác vụ nhóm')),
            node('p', '', t('Choose any agent to coordinate this task. The chat agent selects teammates by skill.', 'Chọn agent bất kỳ để điều phối tác vụ. Agent chọn người phù hợp theo kỹ năng.')));
        this.workspaceField.append(node('span', 'team-field-label', t('Project folder', 'Thư mục dự án')), this.workspace);
        const folderIcon = node('span', 'team-folder-icon');
        folderIcon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3zM3 10h18M12 12.5v4m-2-2h4"/></svg>';
        this.folderAction.addEventListener('click', () => void this.chooseFolder());
        this.folderError.setAttribute('role', 'status');
        this.folderError.hidden = true;
        this.empty.append(folderIcon, node('h2', '', t('Start with a project', 'Bắt đầu với một dự án')),
            node('p', '', t('Choose a folder, then select the agents for your project.', 'Chọn một thư mục, sau đó chọn các agent cho dự án.')));
        const projectControls = node('div', 'team-project-controls');
        projectControls.append(this.workspaceField, this.empty, this.folderAction, this.folderError);
        const actions = node('div', 'team-actions team-launch-actions');
        actions.append(this.settings, this.start);
        this.advanced.append(node('summary', '', t('Advanced options', 'Tùy chọn nâng cao')));
        const manualButton = button(t('Assign teammates manually', 'Tự chọn người thực hiện'), 'team-action');
        manualButton.addEventListener('click', manual);
        this.advanced.append(manualButton);
        this.element.append(this.intro, projectControls, this.leadHeading, this.leads, this.guidance, actions, this.advanced);

        this.workspace.addEventListener('change', () => void this.load());
        this.settings.addEventListener('click', () => window.dispatchEvent(new CustomEvent('clawen:manage-projects',
            { detail: { projectId: this.selectedWorkspace()?.projectId } })));
        this.start.addEventListener('click', () => {
            const workspace = this.selectedWorkspace();
            if (workspace && this.eligibleLeads().some(lead => lead.id === this.chosenLead)) this.open(workspace, this.chosenLead);
        });
        this.render();
    }

    update(roster: TeamRoster): void {
        this.roster = roster;
        const selected = this.workspace.value;
        const workspaces = eligibleProjectWorkspaces(roster);
        this.availableWorkspaces = workspaces;
        const placeholder = node('option', '', t('Select a project folder', 'Chọn thư mục dự án'));
        placeholder.value = '';
        this.workspace.replaceChildren(placeholder, ...workspaces.map(workspace => {
            const item = node('option', '', workspaceName(workspace.id, roster));
            item.value = workspace.id;
            return item;
        }));
        if (workspaces.some(workspace => workspace.id === selected)) this.workspace.value = selected;
        else if (workspaces.length === 1) this.workspace.value = workspaces[0].id;

        void this.load();
    }

    private selectedWorkspace(): StoredWorkspace | undefined {
        return this.availableWorkspaces.find(workspace => workspace.id === this.workspace.value);
    }

    private async chooseFolder(): Promise<void> {
        if (this.picking) return;

        this.picking = true;
        this.folderAction.disabled = true;
        this.folderError.hidden = true;
        this.render();
        try {
            const path = await this.pickFolder();
            if (!path) return;
            if (!safeProjectFolder(path)) throw new Error(projectFolderHint());

            const existing = this.roster.projects.find(project => project.rootDir === path);
            const detail = existing ? { projectId: existing.id } : { projectFolder: path };
            window.dispatchEvent(new CustomEvent('clawen:manage-projects', { detail }));
        } catch (error) {
            this.folderError.textContent = errorText(error);
            this.folderError.hidden = false;
            this.render();
        } finally {
            this.picking = false;
            this.folderAction.disabled = false;
        }
    }

    private eligibleLeads(): StoredAgent[] {
        const active = this.members.filter(agent => eligibleCoordinator(agent) && agentAvailable(agent, this.roster));
        const workers = active.filter(eligibleWorker);
        return active.filter(agent => workers.some(worker => worker.id !== agent.id));
    }

    private async load(): Promise<void> {
        const revision = ++this.revision;
        const workspace = this.selectedWorkspace();
        this.error = '';
        this.members = [];
        this.loading = !!workspace;
        this.render();
        if (!workspace) return;

        try {
            const members = await this.listMembers(workspace.projectId);
            if (revision !== this.revision) return;
            this.members = members || [];
        } catch (error) {
            if (revision !== this.revision) return;
            this.error = errorText(error);
        } finally {
            if (revision === this.revision) {
                this.loading = false;
                const leads = this.eligibleLeads();
                if (!leads.some(lead => lead.id === this.chosenLead)) this.chosenLead = leads.length === 1 ? leads[0].id : '';
                this.render();
            }
        }
    }

    private render(): void {
        const workspace = this.selectedWorkspace();
        const leads = this.eligibleLeads();
        this.leads.replaceChildren(...leads.map(lead => {
            const choice = button('', 'team-launch-lead');
            choice.dataset.leadId = lead.id;
            choice.setAttribute('aria-pressed', String(this.chosenLead === lead.id));
            const img = node('img');
            img.src = 'avatars/' + lead.avatar + '.png';
            img.alt = '';
            const name = node('span', 'team-launch-lead-name');
            name.append(node('strong', '', lead.name), node('small', '', t('Session coordinator', 'Điều phối phiên')));
            const provider = providerMark(lead.provider);
            provider.title = this.roster.providers.find(item => item.id === lead.provider)?.name || lead.provider;
            choice.append(img, name, provider);
            choice.addEventListener('click', () => {
                this.chosenLead = lead.id;
                this.render();
                this.leads.querySelector<HTMLElement>('[data-lead-id="' + CSS.escape(lead.id) + '"]')?.focus();
            });
            return choice;
        }));
        const ready = leads.some(lead => lead.id === this.chosenLead);
        this.start.disabled = !ready || this.loading;
        this.leadHeading.hidden = !workspace || !leads.length;
        this.start.hidden = !leads.length;
        const hasProjects = this.availableWorkspaces.length > 0;
        this.element.classList.toggle('team-launch--empty', !hasProjects);
        this.intro.hidden = !hasProjects;
        this.workspaceField.hidden = !hasProjects;
        this.empty.hidden = hasProjects;
        this.folderAction.classList.toggle('primary', !hasProjects);
        this.advanced.hidden = !workspace;
        this.settings.hidden = !workspace || leads.length > 0 || this.loading;
        this.settings.classList.toggle('primary', !this.settings.hidden);
        this.settings.textContent = t('Set up project team', 'Thiết lập đội ngũ dự án');
        let guidance = t('Your AI team will wait for you to approve its plan before starting any work.', 'Đội ngũ AI sẽ chờ bạn duyệt kế hoạch trước khi bắt đầu.');
        if (!workspace) guidance = t('Choose a project to continue.', 'Chọn dự án để tiếp tục.');
        else if (this.loading) guidance = t('Finding available teammates…', 'Đang tìm các agent khả dụng…');
        else if (this.error) guidance = this.error;
        else if (!leads.length) guidance = t('Add at least two agents with connected providers to this project.', 'Thêm ít nhất hai agent đã kết nối provider vào dự án.');
        else if (!ready) guidance = t('Select the agent you want to coordinate this chat.', 'Chọn agent điều phối hội thoại này.');
        this.guidance.textContent = guidance;
        this.guidance.hidden = !hasProjects || !this.folderError.hidden;
    }
}
