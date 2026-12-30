import { translate } from './i18n.js';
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
    private readonly folderAction = button(translate('team_launcher_open_project_folder'), 'team-action team-open-folder');
    private readonly folderError = node('p', 'team-folder-error');
    private readonly empty = node('div', 'team-project-empty');
    private readonly advanced = node('details', 'team-launch-advanced');
    private availableWorkspaces: StoredWorkspace[] = [];
    private picking = false;
    private readonly leads = node('div', 'team-launch-leads');
    private readonly leadHeading = node('h3', '', translate('team_launcher_who_should_coordinate'));
    private readonly guidance = node('p', 'team-launch-guidance');
    private readonly settings = button('', 'team-action');
    private readonly start = button(translate('team_launcher_open_agent_chat'), 'team-action primary');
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
        this.intro.append(node('h2', '', translate('team_launcher_start_a_team_task')),
            node('p', '', translate('team_launcher_choose_any_agent_to_coordinate_this_task')));
        this.workspaceField.append(node('span', 'team-field-label', translate('team_launcher_project_folder')), this.workspace);
        const folderIcon = node('span', 'team-folder-icon');
        folderIcon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3zM3 10h18M12 12.5v4m-2-2h4"/></svg>';
        this.folderAction.addEventListener('click', () => void this.chooseFolder());
        this.folderError.setAttribute('role', 'status');
        this.folderError.hidden = true;
        this.empty.append(folderIcon, node('h2', '', translate('team_launcher_start_with_a_project')),
            node('p', '', translate('team_launcher_choose_a_folder_then_select_the_agents')));
        const projectControls = node('div', 'team-project-controls');
        projectControls.append(this.workspaceField, this.empty, this.folderAction, this.folderError);
        const actions = node('div', 'team-actions team-launch-actions');
        actions.append(this.settings, this.start);
        this.advanced.append(node('summary', '', translate('team_launcher_advanced_options')));
        const manualButton = button(translate('team_launcher_assign_teammates_manually'), 'team-action');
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
        const placeholder = node('option', '', translate('team_launcher_select_a_project_folder'));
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
            name.append(node('strong', '', lead.name), node('small', '', translate('team_launcher_session_coordinator')));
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
        this.settings.textContent = translate('team_launcher_set_up_project_team');
        let guidance = translate('team_launcher_your_ai_team_will_wait_for_you');
        if (!workspace) guidance = translate('team_launcher_choose_a_project_to_continue');
        else if (this.loading) guidance = translate('team_launcher_finding_available_teammates');
        else if (this.error) guidance = this.error;
        else if (!leads.length) guidance = translate('team_launcher_add_at_least_two_agents_with_connected');
        else if (!ready) guidance = translate('team_launcher_select_the_agent_you_want_to_coordinate');
        this.guidance.textContent = guidance;
        this.guidance.hidden = !hasProjects || !this.folderError.hidden;
    }
}
