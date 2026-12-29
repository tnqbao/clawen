import { t } from './i18n.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import { providerAvailable, type Provider } from './runtime-client.js';
import { safeProjectFolder, type StoredAgent, type StoredProject, type StoredWorkspace } from './roster-client.js';
import type { PlanInput } from './team-client.js';

export interface TeamRoster {
    agents: StoredAgent[];
    projects: StoredProject[];
    workspaces: StoredWorkspace[];
    providers: Provider[];
}

const MAX_GOAL_BYTES = 8192;
const MAX_WORKERS = 6;

function field(label: string, control: HTMLElement): HTMLLabelElement {
    const wrapper = node('label', 'team-field');
    wrapper.append(node('span', 'team-field-label', label), control);
    return wrapper;
}

function option(value: string, label: string, disabled = false): HTMLOptionElement {
    const item = node('option', '', label);
    item.value = value;
    item.disabled = disabled;
    return item;
}

export function teamProjectWorkspace(workspace: StoredWorkspace | undefined): workspace is StoredWorkspace {
    if (!workspace || workspace.legacy || !workspace.projectId || !workspace.path) return false;

    return safeProjectFolder(workspace.path);
}

export function eligibleProjectWorkspaces(roster: TeamRoster): StoredWorkspace[] {
    const projects = new Set(roster.projects.filter(project => safeProjectFolder(project.rootDir)).map(project => project.id));
    return roster.workspaces.filter(workspace => teamProjectWorkspace(workspace) && projects.has(workspace.projectId));
}

export function eligibleCoordinator(agent: StoredAgent): boolean {
    return !agent.legacy && agent.permissionMode === 'read-only';
}

export function eligibleWorker(agent: StoredAgent): boolean {
    return eligibleCoordinator(agent) && (agent.provider === 'codex' || agent.provider === 'claude') && !!agent.skillIds?.length;
}

export function agentAvailable(agent: StoredAgent, roster: TeamRoster): boolean {
    return providerAvailable(roster.providers.find(provider => provider.id === agent.provider));
}

export function agentName(id: string, roster: TeamRoster): string {
    return roster.agents.find(agent => agent.id === id)?.name || t('Unavailable agent', 'Agent không khả dụng');
}

export function workspaceName(id: string, roster: TeamRoster): string {
    const workspace = roster.workspaces.find(item => item.id === id);
    if (!workspace) return t('Unavailable workspace', 'Workspace không khả dụng');

    const project = roster.projects.find(item => item.id === workspace.projectId);
    return project && project.name !== workspace.name ? project.name + ' · ' + workspace.name : workspace.name;
}

export class TeamPlanForm {
    readonly element = node('form', 'team-plan-form');

    private readonly workspace = node('select', 'team-select');
    private readonly leader = node('select', 'team-select');
    private readonly workers = node('div', 'team-workers');
    private readonly goal = node('textarea', 'team-goal');
    private readonly submit = button(t('Request plan', 'Yêu cầu kế hoạch'), 'team-action primary');
    private readonly hint = node('p', 'team-field-hint');
    private readonly selected = new Set<string>();
    private roster: TeamRoster = { agents: [], projects: [], workspaces: [], providers: [] };
    private busy = false;

    constructor(private readonly request: (input: PlanInput) => void, cancel: () => void) {
        this.element.id = 'teamPlanForm';
        this.workspace.id = 'teamWorkspace';
        this.leader.id = 'teamLeadAgent';
        this.goal.id = 'teamGoal';
        this.goal.rows = 5;
        this.goal.placeholder = t('What should this team accomplish?', 'Nhóm cần hoàn thành công việc gì?');
        this.goal.required = true;
        this.submit.type = 'submit';
        this.submit.id = 'teamRequestPlan';

        const intro = node('header', 'team-form-heading');
        intro.append(node('h2', '', t('New team run', 'Tác vụ nhóm mới')),
            node('p', 'team-muted', t('Choose a project and teammates. The coordinator will propose tasks for your approval.',
                'Chọn dự án và các agent. Agent điều phối đề xuất nhiệm vụ để bạn duyệt.')));

        const teammateGroup = node('fieldset', 'team-fieldset');
        const legend = node('legend', 'team-field-label', t('Workers', 'Agent thực hiện'));
        teammateGroup.append(legend, node('p', 'team-field-hint',
            t('Select up to 6 agents. Each receives a separate conversation and provider.',
                'Chọn tối đa 6 agent. Mỗi agent có hội thoại và provider riêng.')), this.workers);

        const actions = node('div', 'team-actions');
        const back = button(t('Cancel', 'Hủy'), 'team-action');
        back.addEventListener('click', cancel);
        actions.append(back, this.submit);

        this.element.append(intro, field(t('Project workspace', 'Workspace dự án'), this.workspace),
            field(t('Coordinator', 'Agent điều phối'), this.leader), teammateGroup,
            field(t('Objective', 'Mục tiêu'), this.goal), this.hint, actions);

        this.workspace.addEventListener('change', () => this.validate());
        this.leader.addEventListener('change', () => {
            this.selected.delete(this.leader.value);
            this.renderWorkers();
            this.validate();
        });
        this.goal.addEventListener('input', () => this.validate());
        this.element.addEventListener('submit', event => {
            event.preventDefault();
            if (!this.validate()) return;

            this.request({
                leadAgentId: this.leader.value, workspaceId: this.workspace.value,
                workerAgentIds: [...this.selected], goal: this.goal.value.trim(),
            });
        });
    }

    update(roster: TeamRoster): void {
        this.roster = roster;
        const lastWorkspace = this.workspace.value;
        const lastLeader = this.leader.value;
        const workspaces = eligibleProjectWorkspaces(roster);
        this.workspace.replaceChildren(option('', t('Choose a project workspace', 'Chọn workspace dự án')),
            ...workspaces.map(item => option(item.id, workspaceName(item.id, roster))));
        if (workspaces.some(item => item.id === lastWorkspace)) this.workspace.value = lastWorkspace;

        this.leader.replaceChildren(option('', t('Choose a coordinator', 'Chọn agent điều phối')),
            ...roster.agents.map(agent => option(agent.id, this.providerLabel(agent), !agentAvailable(agent, roster))));
        if (roster.agents.some(agent => agent.id === lastLeader && agentAvailable(agent, roster))) this.leader.value = lastLeader;

        for (const id of this.selected) {
            if (!roster.agents.some(agent => agent.id === id && agentAvailable(agent, roster))) this.selected.delete(id);
        }

        this.renderWorkers();
        this.validate();
    }

    setBusy(busy: boolean): void {
        this.busy = busy;
        this.workspace.disabled = busy;
        this.leader.disabled = busy;
        this.goal.disabled = busy;
        this.renderWorkers();
        this.validate();
    }

    reset(): void {
        this.workspace.value = '';
        this.leader.value = '';
        this.selected.clear();
        this.goal.value = '';
        this.renderWorkers();
        this.validate();
    }

    private providerLabel(agent: StoredAgent): string {
        const provider = this.roster.providers.find(item => item.id === agent.provider);
        const status = agentAvailable(agent, this.roster) ? '' : ' · ' + t('CLI unavailable', 'CLI không khả dụng');
        return agent.name + ' · ' + (provider?.name || t('No provider', 'Chưa chọn provider')) + status;
    }

    private renderWorkers(): void {
        this.workers.replaceChildren(...this.roster.agents.map(agent => {
            const label = node('label', 'team-worker');
            const check = node('input');
            check.type = 'checkbox';
            check.value = agent.id;
            check.checked = this.selected.has(agent.id);
            check.disabled = this.busy || agent.id === this.leader.value || !agentAvailable(agent, this.roster)
                || (!check.checked && this.selected.size >= MAX_WORKERS);
            const avatar = node('img');
            avatar.src = 'avatars/' + agent.avatar + '.png';
            avatar.alt = '';
            label.append(check, avatar, node('span', '', this.providerLabel(agent)));
            check.addEventListener('change', () => {
                if (check.checked) this.selected.add(agent.id);
                else this.selected.delete(agent.id);
                this.renderWorkers();
                this.workers.querySelector<HTMLInputElement>('input[value="' + CSS.escape(agent.id) + '"]')?.focus();
                this.validate();
            });
            return label;
        }));
    }

    private validate(): boolean {
        const bytes = new TextEncoder().encode(this.goal.value.trim()).length;
        const valid = !!this.workspace.value && !!this.leader.value && this.selected.size > 0
            && this.selected.size <= MAX_WORKERS && bytes > 0 && bytes <= MAX_GOAL_BYTES && !this.busy;
        this.submit.disabled = !valid;
        this.hint.textContent = bytes > MAX_GOAL_BYTES
            ? t('The objective exceeds 8 KiB.', 'Mục tiêu vượt 8 KiB.')
            : t('Read-only plan generation. Workers will not run until you approve the proposed tasks.',
                'Tạo kế hoạch với quyền chỉ đọc. Agent chỉ bắt đầu sau khi bạn duyệt nhiệm vụ.');
        return valid;
    }
}
