import { translate } from './i18n.js';

interface Brief {
    title: string;
    goal?: string;
    deliverable?: string;
    context?: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value : undefined;
}

// Parse only the app's known team prompt envelopes, never arbitrary assistant output.
// The original message remains untouched, and dependency results stay collapsed.
function brief(prompt: string): Brief {
    const workerMarker = 'Task and previous results (JSON data):\n';
    const reportMarker = 'Outcomes (JSON):\n';
    const planMarkers = [
        'User request and permitted roster (JSON data):\n',
        'User request, eligible project roster and bounded visible history from this chat (JSON data):\n',
    ];
    const worker = prompt.startsWith('Execute only this approved task') && prompt.includes(workerMarker);
    const report = prompt.startsWith('Synthesize the actual outcomes') && prompt.includes(reportMarker);
    const planner = prompt.startsWith('You are the ') ? planMarkers.find(marker => prompt.includes(marker)) : undefined;
    const marker = worker ? workerMarker : report ? reportMarker : planner;

    const fallback = {title: translate('team_transcript_team_context')};
    if (!marker || prompt.length > 256_000) return fallback;

    try {
        const data = record(JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length)));
        if (!data) return fallback;
        const count = Array.isArray(data.dependencyResults) ? data.dependencyResults.length : 0;
        const taskCount = Array.isArray(data.tasks) ? data.tasks.length : 0;
        return {
            title: worker ? translate('team_transcript_assigned_task') : report ? translate('team_transcript_report_request') : translate('team_transcript_team_planning'),
            goal: text(data.goal),
            deliverable: worker ? text(data.deliverable) : undefined,
            context: count ? (count === 1 ? translate('team_transcript_count_prior_task_result_provided', { count }) : translate('team_transcript_count_prior_task_results_provided', { count }))
                : taskCount ? translate('team_transcript_taskcount_task_outcomes_provided', { taskCount }) : undefined,
        };
    } catch {
        return fallback;
    }
}

export function renderTeamInput(target: HTMLElement, prompt: string, messageId: string, opened: boolean): void {
    const summary = brief(prompt);
    target.classList.add('team-input-brief');
    const title = document.createElement('strong');
    title.className = 'team-input-title';
    title.textContent = summary.title;
    target.append(title);

    const field = (label: string, content?: string) => {
        if (!content) return;
        const row = document.createElement('p');
        const name = document.createElement('span');
        name.className = 'team-input-label';
        name.textContent = label;
        row.append(name, document.createTextNode(content));
        target.append(row);
    };
    field(translate('team_transcript_goal'), summary.goal);
    field(translate('team_transcript_deliverable'), summary.deliverable);
    if (summary.context) {
        const context = document.createElement('small');
        context.className = 'team-input-context';
        context.textContent = summary.context;
        target.append(context);
    }

    const details = document.createElement('details');
    details.dataset.teamInput = messageId;
    details.open = opened;
    const caption = document.createElement('summary');
    caption.textContent = translate('team_transcript_internal_context');
    const raw = document.createElement('pre');
    raw.className = 'team-input-raw';
    raw.textContent = prompt;
    details.append(caption, raw);
    target.append(details);
}

