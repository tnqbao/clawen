import { t } from './i18n.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import { errorText } from './runtime-client.js';
import type { StoredAgent, StoredWorkspace } from './roster-client.js';
import { agentAvailable, teamProjectWorkspace, workspaceName, type TeamRoster } from './team-form.js';
import { providerMark } from './provider-mark.js';

export class TeamLauncher {
    readonly element = node('section', 'team-launch');
    private readonly workspace = node('select', 'team-select');
    private readonly leads = node('div', 'team-launch-leads');
    private readonly leadHeading = node('h3', '', t('Who should lead?', 'Ai sẽ phụ trách?'));
    private readonly guidance = node('p', 'team-launch-guidance');
    private readonly settings = button('', 'team-action');
    private readonly start = button(t('Open lead chat', 'Mở chat trưởng nhóm'), 'team-action primary');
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
    ) {
        this.workspace.id = 'teamLaunchWorkspace';
        const title = node('header', 'team-launch-intro');
        title.append(node('h2', '', t('Work with your AI team', 'Làm việc cùng đội ngũ AI')),
            node('p', '', t('Tell the team lead what you need. It picks suitable teammates and prepares a plan for you to review.',
                'Nói với trưởng nhóm điều bạn cần. Agent sẽ chọn đồng đội phù hợp và chuẩn bị kế hoạch để bạn duyệt.')));
        const steps = node('ol', 'team-launch-steps');
        for (const label of [t('Choose a project', 'Chọn dự án'), t('Describe your work in chat', 'Mô tả công việc trong chat'),
            t('Review the plan and approve', 'Xem và duyệt kế hoạch')]) steps.append(node('li', '', label));

        const field = node('label', 'team-field');
        field.append(node('span', 'team-field-label', t('Project folder', 'Thư mục dự án')), this.workspace);
        const actions = node('div', 'team-actions team-launch-actions');
        actions.append(this.settings, this.start);
        const advanced = node('details', 'team-launch-advanced');
        advanced.append(node('summary', '', t('Advanced options', 'Tùy chọn nâng cao')));
        const manualButton = button(t('Assign teammates manually', 'Tự chọn người thực hiện'), 'team-action');
        manualButton.addEventListener('click', manual);
        advanced.append(manualButton);
        this.element.append(title, steps, field, this.leadHeading, this.leads, this.guidance, actions, advanced);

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
        const workspaces = roster.workspaces.filter(workspace => teamProjectWorkspace(workspace) && roster.projects.some(project => project.id === workspace.projectId));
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
        return this.roster.workspaces.find(workspace => workspace.id === this.workspace.value);
    }

    private eligibleLeads(): StoredAgent[] {
        const active = this.members.filter(agent => agentAvailable(agent, this.roster));
        return active.filter(agent => agent.role === 'lead' && active.some(other => other.id !== agent.id));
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
            name.append(node('strong', '', lead.name), node('small', '', t('Team lead', 'Trưởng nhóm')));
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
        this.settings.hidden = leads.length > 0 || this.loading;
        this.settings.classList.toggle('primary', !this.settings.hidden);
        this.settings.textContent = workspace ? t('Set up project team', 'Thiết lập đội ngũ dự án') : t('Manage projects', 'Quản lý dự án');
        let guidance = t('Your AI team will wait for you to approve its plan before starting any work.', 'Đội ngũ AI sẽ chờ bạn duyệt kế hoạch trước khi bắt đầu.');
        if (!workspace) guidance = t('Choose a project folder, or create a project if you have none.', 'Chọn thư mục dự án hoặc tạo dự án mới.');
        else if (this.loading) guidance = t('Finding available teammates…', 'Đang tìm các agent khả dụng…');
        else if (this.error) guidance = this.error;
        else if (!leads.length) guidance = t('Add a Lead and at least one teammate with a connected provider to this project.', 'Thêm một trưởng nhóm và ít nhất một agent đã kết nối provider vào dự án.');
        else if (!ready) guidance = t('Select the lead you want to ask.', 'Chọn trưởng nhóm bạn muốn giao việc.');
        this.guidance.textContent = guidance;
    }
}
