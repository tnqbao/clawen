/* Explicit QA-only Team runtime fixture. Never imported by the production app. */
(() => {
    if (window.top !== window) return;
    const api = window.go?.main?.Runtime;
    if (!api) throw new Error('Requires the isolated runtime-chat QA fixture');
    const now = () => new Date().toISOString();
    const clone = value => structuredClone(value);
    const storageKey = 'clawen-team-qa-fixture';
    const data = JSON.parse(localStorage.getItem(storageKey) || 'null') || {
        sequence: 0, number: 0, runs: [], pending: {}, calls: {request: 0, approve: 0, worker: 0, stop: 0, retry: 0, report: 0},
    };
    data.reviews ||= {};
    data.events ||= [];
    data.calls.apply ||= 0;
    const save = () => localStorage.setItem(storageKey, JSON.stringify(data));
    const listeners = [];
    const eventsOn = window.runtime.EventsOn.bind(window.runtime);
    window.runtime.EventsOn = (name, listener) => {
        if (name !== 'clawen:team-event') return eventsOn(name, listener);
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
    };
    const emit = (snapshot, task, attempt, kind, status, delay = 0) => {
        snapshot.lastSequence = ++data.sequence;
        snapshot.run.updatedAt = now();
        const event = {sequence: data.sequence, runId: snapshot.run.id, taskId: task?.id || '',
            attemptId: attempt?.id || '', kind, status, ignoredRawGoal:'must not cross office'};
        data.events.push(event);
        save();
        const notify = () => listeners.forEach(listener => listener(clone(event)));
        if (delay) setTimeout(notify, delay);
        else notify();
    };
    const snapshotOfRun = id => {
        const snapshot = data.runs.find(item => item.run.id === id);
        if (!snapshot) throw new Error('Unknown fixture run');
        return snapshot;
    };
    const snapshotOfTask = id => {
        const snapshot = data.runs.find(item => item.tasks.some(task => task.id === id));
        if (!snapshot) throw new Error('Unknown fixture task');
        return snapshot;
    };
    const project = {id:'fixture-project',name:'Demo project',description:'QA only',rootDir:'/fixture/workspace',createdAt:now(),updatedAt:now()};
    const workspace = {id:'fixture-workspace',name:'Demo workspace',projectId:project.id,path:'/fixture/workspace',legacy:false,createdAt:now(),updatedAt:now()};
    const listAgents = api.ListAgents.bind(api);
    api.ListAgents = async () => (await listAgents()).map(agent => agent.id === 'cat6' ? {...agent,provider:'claude'} : agent);
    const listSessions = api.ListSessions.bind(api);
    api.ListSessions = async id => (await listSessions(id)).map(session =>
        ['minh-1','cam-1'].includes(session.id) ? {...session,teamManaged:true} : session);
    api.ListProjects = async () => [project];
    api.ListWorkspaces = async id => id === '' || id === project.id ? [workspace] : [];
    api.ListTeamRuns = async id => clone(data.runs.map(item => item.run).filter(run => !id || run.workspaceId === id));
    api.GetTeamRun = async id => { await new Promise(resolve=>setTimeout(resolve,15)); return clone(snapshotOfRun(id)); };
    api.TeamEvents = async (id,after) => clone(data.events.filter(event=>event.runId===id && event.sequence>after));
    api.GetTeamRuns = async ids => { await new Promise(resolve=>setTimeout(resolve,15)); return clone(ids.map(snapshotOfRun)); };
    api.TeamEventsBatch = async (ids,after) => clone(data.events.filter(event=>ids.includes(event.runId) && event.sequence>after));
    api.ListLeadTeamRuns = async requests => {
        const runs = await api.ListTeamRuns('');
        return requests.map(({sessionId,offset})=>{
            const source = runs.filter(run=>run.sourceSessionId===sessionId).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
            return {sessionId,runs:source.slice(offset,offset+12),hasMore:source.length>offset+12,planTranscript:runs.some(run=>run.leadSessionId===sessionId)};
        });
    };

    api.RequestTeamPlan = async input => {
        if (input.workspaceId !== workspace.id || !['black','orange','cat4'].includes(input.leadAgentId) || input.workerAgentIds.includes(input.leadAgentId) || !input.workerAgentIds.length) throw new Error('Invalid fixture input');
        data.calls.request++;
        const request = { ...input, id:'request-'+(++data.number), sessionId:'minh-1',turnId:'fixture-plan',status:'running' };
        data.pending[request.id] = {request,finished:false};
        save();
        return clone(request);
    };
    api.CollectTeamPlan = async id => {
        const entry = data.pending[id];
        if (!entry) throw new Error('Unknown request');
        if (!entry.finished) return {request:clone(entry.request)};
        if (entry.snapshotId) return {request:clone(entry.request),snapshot:clone(snapshotOfRun(entry.snapshotId))};
        if (entry.request.status === 'cancelled') return {request:clone(entry.request)};
        const run = {id:'run-'+(++data.number),leadAgentId:entry.request.leadAgentId,workspaceId:workspace.id,
            leadSessionId:'minh-1',goal:entry.request.goal,status:'proposed',revision:1,createdAt:now(),updatedAt:now()};
        const tasks = entry.request.workerAgentIds.map((workerAgentId,index) => ({
            id:run.id+'-task-'+index,runId:run.id,workerAgentId,goal:index?'Check result':'Inspect source <img id="injected-team">',
            deliverable:index?'Review note':'Verified result',dependencies:index?[run.id+'-task-0']:[],
            position:index,status:'proposed',result:'',error:'',createdAt:now(),updatedAt:now(),
        }));
        entry.request.status = 'proposed';
        entry.snapshotId = run.id;
        const snapshot = {run,tasks,attempts:[],approvals:[],lastSequence:data.sequence};
        data.runs.unshift(snapshot);
        emit(snapshot,null,null,'run-proposed','proposed');
        return {request:clone(entry.request),snapshot:clone(snapshot)};
    };
    api.CancelTeamPlan = async id => {
        const entry = data.pending[id];
        entry.request.status = 'cancelled';
        entry.finished = true;
        save();
        return clone(entry.request);
    };
    const launch = (snapshot, task) => {
        data.calls.worker++;
        task.status = 'running';
        const attempt = {id:'attempt-'+(++data.number),taskId:task.id,runId:snapshot.run.id,agentId:task.workerAgentId,
            provider:'codex',sessionId:'cam-1',turnId:'fixture-worker',permission:'read-only',result:'',error:'',
            number:snapshot.attempts.filter(item => item.taskId === task.id).length+1,status:'running',updatedAt:now()};
        snapshot.attempts.push(attempt);
        emit(snapshot,task,attempt,'attempt-started','running');
    };
    api.DecideTeamRun = async input => {
        if (!input.key) throw new Error('Missing command key');
        const snapshot = snapshotOfRun(input.runId);
        if (input.revision !== snapshot.run.revision || snapshot.run.status !== 'proposed') throw new Error('Invalid revision');
        snapshot.run.revision++;
        snapshot.run.status = input.approve ? 'queued' : 'rejected';
        if (input.approve) data.calls.approve++;
        snapshot.tasks.forEach(task => task.status = input.approve ? 'queued' : 'rejected');
        emit(snapshot,null,null,input.approve?'run-approved':'run-rejected',snapshot.run.status);
        if (input.approve) {
            snapshot.tasks.forEach(task => emit(snapshot,task,null,'task-queued','queued',120));
            snapshot.run.status = 'running';
            launch(snapshot,snapshot.tasks[0]);
        }
        return clone(snapshot);
    };
    api.ReviseTeamPlan = async input => {
        const snapshot = snapshotOfRun(input.runId);
        if (window.__rejectRevision) throw Error('Revision rejected by fixture');
        if (!input.key || snapshot.run.revision !== input.revision || snapshot.run.status !== 'proposed' || snapshot.attempts.length) throw Error('Invalid revision');
        snapshot.revisions ||= [];
        snapshot.revisions.push({revision:snapshot.run.revision,goal:snapshot.run.goal,tasks:clone(snapshot.tasks),createdAt:now()});
        snapshot.run.revision++;
        snapshot.run.goal=input.goal;
        snapshot.tasks=input.tasks.map((task,position)=>({...task,position,runId:input.runId,status:'proposed',result:'',error:'',createdAt:now(),updatedAt:now()}));
        data.calls.revise=(data.calls.revise||0)+1;
        emit(snapshot,null,null,'run-revised','proposed');
        return clone(snapshot);
    };
    api.SkipBlockedTeamTask = async input => {
        const snapshot = snapshotOfTask(input.taskId);
        const task = snapshot.tasks.find(item=>item.id===input.taskId);
        if (!input.key || !input.reason.trim() || snapshot.run.revision !== input.revision || task.status!=='blocked') throw Error('Cannot skip');
        task.status='cancelled'; task.skipped=true; task.skipReason=input.reason;
        data.calls.skip=(data.calls.skip||0)+1;
        emit(snapshot,task,null,'task-skipped','cancelled');
        return clone(snapshot);
    };
    api.CancelTeamTask = async input => {
        const snapshot = snapshotOfTask(input.taskId);
        const task = snapshot.tasks.find(item=>item.id===input.taskId);
        const attempt = snapshot.attempts.findLast(item=>item.taskId===task.id);
        if (attempt) attempt.status = 'cancelled';
        task.status = 'cancelled';
        data.calls.stop++;
        emit(snapshot,task,attempt,'attempt-finished','cancelled');
        return clone(snapshot);
    };
    api.RetryTeamTask = async input => {
        const snapshot = snapshotOfTask(input.taskId);
        data.calls.retry++;
        launch(snapshot,snapshot.tasks.find(item=>item.id===input.taskId));
        return clone(snapshot);
    };
    api.CancelTeamRun = async input => {
        const snapshot = snapshotOfRun(input.runId);
        snapshot.run.status='cancelled';
        snapshot.tasks.forEach(task=>task.status='cancelled');
        emit(snapshot,null,null,'run-cancelled','cancelled');
        return clone(snapshot);
    };
    api.RequestTeamReport = async input => {
        const snapshot = snapshotOfRun(input.runId);
        data.calls.report++;
        snapshot.run.reportSessionId = 'minh-1';
        emit(snapshot,null,null,'report-bound',snapshot.run.status);
        return clone(snapshot);
    };
    api.TeamEditCapability = async () => window.__teamEditSupported === true;
    api.RequestTeamEdit = async input => {
        if (!window.__teamEditSupported) throw new Error('Unsupported');
        const snapshot = snapshotOfRun(input.runId);
        const task = snapshot.tasks.find(item=>item.id===input.taskId);
        const attempt = snapshot.attempts.find(item=>item.id===input.attemptId);
        if (!task || task.status !== 'completed' || !attempt || attempt.status !== 'completed') throw new Error('Task not complete');
        if (!Array.isArray(input.files) || !input.files.length || input.files.length > 8) throw new Error('Invalid files');
        if (input.files.some(file=>file.replacement==='Old contents')) throw new Error('No changes');
        const id = 'approval-'+(++data.number);
        const approval = {id,runId:input.runId,workspaceId:workspace.id,agentId:attempt.agentId,taskId:task.id,attemptId:attempt.id,
            mode:'reviewed-edit',changeHash:'fixture-hash-'+id,canonicalRoot:workspace.path,status:'proposed',expiresAt:new Date(Date.now()+(window.__teamEditExpired ? -60000 : 600000)).toISOString()};
        snapshot.approvals.push(approval);
        data.reviews[id] = {approvalId:id,runId:input.runId,workspaceId:workspace.id,agentId:attempt.agentId,taskId:task.id,attemptId:attempt.id,
            changeHash:approval.changeHash,files:input.files.map(file=>({path:file.path,before:'Old contents',after:file.replacement})),status:approval.status,expiresAt:approval.expiresAt};
        emit(snapshot,task,attempt,'approval-proposed','waiting-approval');
        return clone(data.reviews[id]);
    };
    api.GetTeamEdit = async input => {
        const review = clone(data.reviews[input.approvalId]);
        if (window.__teamEditMismatch) review.workspaceId='wrong-workspace';
        return review;
    };
    api.DecideTeamEdit = async input => {
        const snapshot = snapshotOfRun(input.runId);
        const approval = snapshot.approvals.find(item=>item.id===input.approvalId);
        if (!approval || approval.changeHash!==input.changeHash || approval.status!=='proposed') throw new Error('Bad grant');
        approval.status = input.approve?'approved':'rejected';
        data.reviews[approval.id].status=approval.status;
        emit(snapshot,null,null,'approval-decided','completed');
        return clone(data.reviews[approval.id]);
    };
    api.RevokeTeamEdit = async input => {
        const snapshot = snapshotOfRun(input.runId);
        const approval = snapshot.approvals.find(item=>item.id===input.approvalId);
        if (!approval || approval.changeHash!==input.changeHash || approval.status!=='approved') throw new Error('Bad grant');
        approval.status='revoked';
        data.reviews[approval.id].status=approval.status;
        emit(snapshot,null,null,'approval-revoked','completed');
        return clone(data.reviews[approval.id]);
    };
    api.ApplyTeamEdit = async input => {
        const snapshot = snapshotOfRun(input.runId);
        const approval = snapshot.approvals.find(item=>item.id===input.approvalId);
        if (!approval || approval.status!=='approved' || approval.changeHash!==input.changeHash) throw new Error('Bad grant');
        if (window.__teamEditConflict) throw new Error('Workspace changed since review');
        data.calls.apply++;
        approval.status='applied';
        data.reviews[approval.id].status=approval.status;
        emit(snapshot,null,null,'approval-applied','completed');
        return clone(data.reviews[approval.id]);
    };
    window.__teamFixture = {
        calls: data.calls,
        seedLeadHistory(count) {
            const original = data.runs[0];
            const ids = [];
            for (let i=0;i<count;i++) {
                const copy = clone(original);
                const id = 'history-'+(++data.number);
                copy.run.id = id;
                copy.run.goal = 'Historical plan '+i;
                copy.run.status = 'completed';
                copy.run.createdAt = new Date(2025,0,i+1).toISOString();
                copy.run.updatedAt = copy.run.createdAt;
                copy.tasks = [];
                copy.attempts = [];
                copy.approvals = [];
                copy.lastSequence = data.sequence;
                data.runs.push(copy);
                ids.push(id);
            }
            save();
            emit(original,null,null,'run-approved',original.run.status);
            return ids;
        },
        finishPlan() {
            const entry = Object.values(data.pending).find(item=>!item.finished);
            if (!entry) throw new Error('No pending fixture plan');
            entry.finished = true;
            save();
        },
        blockWaitingTasks() {
            const snapshot=data.runs[0];
            snapshot.run.status='blocked';
            snapshot.tasks.filter(task=>task.status==='queued').forEach(task=>{
                task.status='blocked';
                emit(snapshot,task,null,'task-blocked','blocked');
            });
        },
        finishTask(runId) {
            const snapshot = snapshotOfRun(runId);
            const task = snapshot.tasks.find(item=>item.status==='running');
            if (!task) throw new Error('No running fixture task');
            const attempt = snapshot.attempts.findLast(item=>item.taskId===task.id);
            task.status='completed';
            attempt.status='completed';
            task.result='Safe result <script id="injected-team-result">bad</script>';
            emit(snapshot,task,attempt,'attempt-finished','completed');
            const next = snapshot.tasks.find(item=>item.status==='queued');
            if (next) launch(snapshot,next);
            else {
                snapshot.run.status='completed';
                emit(snapshot,null,null,'run-completed','completed');
            }
        },
    };
})();
