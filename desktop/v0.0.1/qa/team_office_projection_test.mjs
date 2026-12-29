import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../frontend/team-office-state.js', import.meta.url), 'utf8');
const { OfficeTeamProjection, normalizeOfficeTeamState } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const leadId = 'lead', workerId = 'worker';
const task = (status, attemptId = '', id = 'task') => ({id, runId:'run', leadId, workerId, status, attemptId});
const event = (sequence, kind, status, attemptId = '', taskId = 'task') => ({sequence, runId:'run', taskId, attemptId, kind, status});
const state = (sequence, tasks, events = []) => ({sequence,tasks,events});
const projector = new OfficeTeamProjection();

assert.equal(normalizeOfficeTeamState(state(1, [task('unknown')], [])), null);
assert.equal(normalizeOfficeTeamState(state(1, [task('queued'),task('running')], [])), null);
const input = state(1, [{...task('queued'), goal:'private goal'}], [{...event(1,'task-queued','queued'), result:'private result'}]);
assert.equal(Object.hasOwn(normalizeOfficeTeamState(input).tasks[0],'goal'),false);
assert.equal(Object.hasOwn(normalizeOfficeTeamState(input).events[0],'result'),false);

// Initial snapshot is state, never an event replay.
assert.equal(projector.accept(input,true).reconcile,true);
assert.equal(projector.peek(),undefined);
assert.deepEqual(projector.agent(workerId),{present:true,running:false,status:'queued',coordination:null});
assert.deepEqual(projector.agent(leadId),{present:true,running:false,status:null,coordination:{total:1,running:0,pending:1,waiting:0,completed:0,failed:0}});

projector.accept(state(2,[task('queued')],[event(2,'task-retried','queued')]),true);
const cue = projector.take();
assert.equal(cue.kind,'dispatch');
assert.deepEqual([cue.source,cue.receiver],[leadId,workerId]);
assert.equal(projector.valid(cue),true);
projector.accept(state(2,[task('queued')],[event(2,'task-retried','queued')]),true);
assert.equal(projector.peek(),undefined);

// Real start drives typing; only the persisted terminal event drives report.
projector.accept(state(3,[task('running','attempt-a')],[event(3,'attempt-started','running','attempt-a')]),true);
assert.equal(projector.agent(workerId).running,true);
assert.equal(projector.agent(leadId).running,false);
assert.equal(projector.agent(leadId).coordination.running,1);
assert.equal(projector.peek(),undefined);
projector.accept(state(4,[task('failed','attempt-a')],[event(4,'attempt-finished','failed','attempt-a')]),true);
assert.equal(projector.valid(cue),false);
const report = projector.take();
assert.deepEqual([report.kind,report.outcome,report.source,report.receiver],['report','failed',workerId,leadId]);
assert.equal(projector.agent(workerId).running,false);
assert.equal(projector.valid(report),true);

// A new attempt invalidates a stale report and queues one dispatch only.
projector.accept(state(6,[task('queued','attempt-a')],[event(5,'task-retried','queued'),event(6,'task-queued','queued')]),true);
assert.equal(projector.valid(report),false);
assert.equal(projector.take().sequence,6);
assert.equal(projector.peek(),undefined);
projector.accept(state(7,[task('running','attempt-b')],[event(7,'attempt-started','running','attempt-b')]),true);
projector.accept(state(8,[task('running','attempt-b')],[event(8,'attempt-finished','completed','attempt-a')]),true);
assert.equal(projector.peek(),undefined);

// Missing sequences reconcile to state only, no old animation.
assert.equal(projector.accept(state(10,[task('completed','attempt-b')],[event(10,'attempt-finished','completed','attempt-b')]),true).reconcile,true);
assert.equal(projector.peek(),undefined);
assert.equal(projector.agent(workerId).present,false);
assert.equal(projector.accept(state(9,[task('queued')]),true).accepted,false);

// Hidden / detached baseline suppresses cues and replaying an equal
// sequence cannot re-create a visual command.
projector.accept(state(11,[task('queued')],[event(11,'task-queued','queued')]),false);
assert.equal(projector.peek(),undefined);
projector.accept(state(11,[task('queued')],[event(11,'task-queued','queued')]),true);
assert.equal(projector.peek(),undefined);
projector.accept(state(12,[task('cancelled')],[event(12,'task-cancelled','cancelled')]),true);
assert.equal(projector.peek(),undefined);
assert.equal(projector.agent(workerId).present,false);

// A coordinator's monitor counts only tasks from active runs, and direct
// worker execution stays distinguishable even if that worker coordinates.
const multiple = new OfficeTeamProjection();
multiple.accept(state(20, [
    task('running','attempt-c','active'),
    task('completed','attempt-d','done'),
    task('failed','attempt-e','failed'),
    task('blocked','','blocked'),
    {...task('queued','','nested'),runId:'other-active',leadId:workerId,workerId:'other'},
    {...task('completed','archived-attempt','archived'),runId:'archive'},
]), false);
assert.deepEqual(multiple.agent(leadId).coordination,{total:4,running:1,pending:0,waiting:1,completed:1,failed:1});
assert.equal(multiple.agent(leadId).running,false);
assert.equal(multiple.agent(workerId).running,true);
assert.equal(multiple.agent(workerId).coordination.pending,1);
multiple.accept(state(21,[task('completed','attempt-c','active'),task('failed','attempt-e','failed')]),false);
assert.equal(multiple.agent(leadId).coordination,null);
assert.equal(multiple.agent(leadId).present,false);

console.log('PASS team Office durable state, coordinator progress, dedup, stale attempts, cancellation, bounded privacy and reconnect');
