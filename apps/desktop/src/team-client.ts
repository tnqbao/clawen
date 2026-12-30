import { translate } from './i18n.js';
/** Team runtime contract. No production fallback or synthetic task state. */
import { runtimeBinding, type RuntimeBinding } from './runtime-client.js';

export type TeamStatus = 'proposed' | 'queued' | 'running' | 'completed' | 'failed'
    | 'cancelled' | 'interrupted' | 'rejected' | 'waiting-approval' | 'blocked'
    | 'report-ready' | 'acknowledged';

export interface TeamRun {
    id: string;
    leadAgentId: string;
    workspaceId: string;
    leadSessionId: string;
    reportSessionId?: string;
    reportTurnId?: string;
    goal: string;
    status: TeamStatus;
    revision: number;
    sourceSessionId?: string;
    projectRouted?: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface TeamTask {
    id: string;
    runId: string;
    workerAgentId: string;
    goal: string;
    deliverable: string;
    dependencies: string[] | null;
    position: number;
    workerRole?: string;
    requiredSkillIds?: string[];
    assignmentReason?: string;
    skipped?: boolean;
    skipReason?: string;
    status: TeamStatus;
    result: string;
    error: string;
    createdAt: string;
    updatedAt: string;
}

export interface TeamAttempt {
    id: string;
    taskId: string;
    runId: string;
    agentId: string;
    provider: string;
    sessionId: string;
    turnId: string;
    permission: string;
    result: string;
    error: string;
    number: number;
    status: TeamStatus;
    updatedAt: string;
}

export interface TeamApproval {
    id: string;
    runId: string;
    taskId: string;
    attemptId: string;
    workspaceId: string;
    agentId: string;
    mode: string;
    changeHash: string;
    canonicalRoot: string;
    status: 'proposed' | 'approved' | 'rejected' | 'revoked' | 'consumed' | 'applied' | 'apply-failed' | 'recovery-required';
    expiresAt: string;
}

export interface PlanRevision {
    revision: number;
    goal: string;
    tasks: TeamTask[] | null;
    createdAt: string;
}

export interface RevisionTask {
    id: string;
    workerAgentId: string;
    goal: string;
    deliverable: string;
    dependencies: string[];
    requiredSkillIds?: string[];
    assignmentReason?: string;
}

export interface RevisePlanInput {
    runId: string;
    revision: number;
    key: string;
    goal: string;
    tasks: RevisionTask[];
}

export interface SkipTaskInput { taskId: string; revision: number; key: string; reason: string }

export interface TeamSnapshot {
    run: TeamRun;
    tasks: TeamTask[] | null;
    attempts: TeamAttempt[] | null;
    approvals: TeamApproval[] | null;
    lastSequence: number;
    revisions?: PlanRevision[] | null;
}

export interface TeamEvent {
    sequence: number;
    runId: string;
    taskId: string;
    attemptId: string;
    kind: string;
    status: TeamStatus;
}

export interface PlanInput {
    leadAgentId: string;
    workspaceId: string;
    workerAgentIds: string[];
    goal: string;
}

export interface PlanRequest extends PlanInput {
    autoDispatchReadOnly?: boolean;
    noDelegation?: boolean;
    answerCommitted?: boolean;
    answerPreview?: string;
    runId?: string;
    reportPending?: boolean;
    reportStatus?: TeamStatus;
    reportPreview?: string;
    reportCommitted?: boolean;
    reportError?: string;
    conversationReply?: boolean;
    id: string;
    sessionId: string;
    turnId: string;
    status: TeamStatus;
    error?: string;
}

export interface ProposalResult {
    request: PlanRequest;
    snapshot?: TeamSnapshot | null;
}

export interface EditIdentity {
    runId: string;
    approvalId: string;
}
export interface EditReview {
    approvalId: string;
    runId: string;
    workspaceId: string;
    agentId: string;
    taskId: string;
    attemptId: string;
    changeHash: string;
    files: { path: string; before: string; after: string; beforeSHA256?: string; afterSHA256?: string }[];
    status: TeamApproval['status'];
    expiresAt: string;
}
export interface EditProposal {
    runId: string;
    taskId: string;
    attemptId: string;
    files: { path: string; replacement: string }[];
    key: string;
}
export interface EditDecision extends EditIdentity {
    changeHash: string;
    approve: boolean;
    key: string;
}
export interface EditApply extends EditIdentity { changeHash: string }
export interface EditRevoke extends EditApply { key: string }

interface RunCommand { runId: string; key: string }
interface TaskCommand { taskId: string; key: string }
interface RunDecision extends RunCommand { revision: number; approve: boolean }

export interface LeadPageRequest { sessionId: string; offset: number }
export interface LeadPage { sessionId: string; runs: TeamRun[]; hasMore: boolean; planTranscript: boolean }
export const LEAD_PAGE_SIZE = 12;
export const TEAM_SNAPSHOT_BATCH_SIZE = 64;

export interface TeamBinding extends RuntimeBinding {
    ListTeamRuns(workspaceId: string): Promise<TeamRun[] | null>;
    GetTeamRun(runId: string): Promise<TeamSnapshot>;
    GetTeamRuns?(runIds: string[]): Promise<TeamSnapshot[]>;
    ListLeadTeamRuns?(requests: LeadPageRequest[]): Promise<LeadPage[]>;
    TeamEvents?(runId: string, after: number): Promise<TeamEvent[] | null>;
    TeamEventsBatch?(runIds: string[], after: number): Promise<TeamEvent[] | null>;
    RequestTeamPlan(input: PlanInput): Promise<PlanRequest>;
    CollectTeamPlan(requestId: string): Promise<ProposalResult>;
    CancelTeamPlan(requestId: string): Promise<PlanRequest>;
    ReviseTeamPlan?(input: RevisePlanInput): Promise<TeamSnapshot>;
    SkipBlockedTeamTask?(input: SkipTaskInput): Promise<TeamSnapshot>;
    DecideTeamRun(input: RunDecision): Promise<TeamSnapshot | void>;
    CancelTeamRun(input: RunCommand): Promise<TeamSnapshot | void>;
    CancelTeamTask(input: TaskCommand): Promise<TeamSnapshot | void>;
    RetryTeamTask(input: TaskCommand): Promise<TeamSnapshot | void>;
    ResumeTeamRun?(runId: string): Promise<TeamSnapshot | void>;
    RequestTeamReport?(input: RunCommand): Promise<TeamSnapshot | void>;
    CancelTeamReport?(runId: string): Promise<TeamSnapshot | void>;
    TeamEditCapability?(): Promise<boolean>;
    RequestTeamEdit?(input: EditProposal): Promise<unknown>;
    GetTeamEdit?(input: EditIdentity): Promise<EditReview>;
    DecideTeamEdit?(input: EditDecision): Promise<unknown>;
    ApplyTeamEdit?(input: EditApply): Promise<unknown>;
    RevokeTeamEdit?(input: EditRevoke): Promise<unknown>;
}

const inflightSnapshots = new WeakMap<TeamBinding, Map<string, Promise<TeamSnapshot>>>();

// One native projection per bounded missing-id chunk. Concurrent lead and
// task readers share the same in-flight snapshot without keeping stale caches.
export function getTeamSnapshots(binding: TeamBinding, ids: string[]): Promise<TeamSnapshot[]> {
    let pending = inflightSnapshots.get(binding);
    if (!pending) {
        pending = new Map();
        inflightSnapshots.set(binding, pending);
    }
    const requests = pending;
    const missing = [...new Set(ids)].filter(id => !requests.has(id));
    for (let i = 0; i < missing.length; i += TEAM_SNAPSHOT_BATCH_SIZE) {
        const chunk = missing.slice(i, i + TEAM_SNAPSHOT_BATCH_SIZE);
        const batch = (binding.GetTeamRuns ? binding.GetTeamRuns(chunk) : Promise.all(chunk.map(id => binding.GetTeamRun(id))))
            .then(snapshots => new Map(snapshots.map(snapshot => [snapshot.run.id, snapshot])));
        for (const id of chunk) {
            const request = batch.then(found => {
                const snapshot = found.get(id);
                if (!snapshot) throw new Error(translate('team_client_team_plan_not_found'));
                return snapshot;
            }).finally(() => requests.delete(id));
            requests.set(id, request);
        }
    }
    return Promise.all(ids.map(id => requests.get(id)!));
}

const required: readonly (keyof TeamBinding)[] = [
    'ListTeamRuns', 'GetTeamRun', 'RequestTeamPlan', 'CollectTeamPlan',
    'CancelTeamPlan', 'DecideTeamRun', 'CancelTeamRun', 'CancelTeamTask', 'RetryTeamTask',
];

export function teamBinding(): TeamBinding | undefined {
    const binding = runtimeBinding() as TeamBinding | undefined;
    return binding && required.every(key => typeof binding[key] === 'function') ? binding : undefined;
}

interface EventWindow extends Window {
    runtime?: {
        EventsOn(name: string, callback: (event: TeamEvent) => void): () => void;
    };
}

export function subscribeToTeam(callback: (event: TeamEvent) => void): (() => void) | undefined {
    return (window as EventWindow).runtime?.EventsOn('clawen:team-event', callback);
}

export function key(): string {
    // Idempotency keys are request identifiers, not credentials.
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
}

export const liveRun = (status: TeamStatus): boolean =>
    ['queued', 'running', 'waiting-approval', 'blocked', 'interrupted', 'report-ready'].includes(status);
