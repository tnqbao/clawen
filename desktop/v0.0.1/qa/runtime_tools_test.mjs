import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const i18nSource = Buffer.from((await readFile(new URL('../frontend/i18n.js', import.meta.url), 'utf8'))
    .replace('./translations.js', new URL('../frontend/translations.js', import.meta.url).href));
const i18nURL = 'data:text/javascript;base64,' + i18nSource.toString('base64');
const displaySource = (await readFile(new URL('../frontend/tool-display.js', import.meta.url), 'utf8'))
    .replace('./i18n.js', i18nURL);
const displayURL = 'data:text/javascript;base64,' + Buffer.from(displaySource).toString('base64');
const { toolActionDisplay, officeToolDisplay, localizeActivityLabel, normalizeToolAction, normalizeToolDetails, chatToolLabel } = await import(displayURL);
const compiled = (await readFile(new URL('../frontend/runtime-tools.js', import.meta.url), 'utf8'))
    .replace('./tool-display.js', displayURL);
const { ToolActivityIndex, groupToolActivity, partitionToolActivity } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

const index = new ToolActivityIndex();
const event = (sessionId, turnId, toolId, toolCategory, toolStatus) => ({
    agentId: 'fixture', kind: 'tool', sessionId, turnId, toolId, toolCategory, toolStatus,
});
const tool = (session, turn, id) => index.byTurn(session).get(turn)?.find(item => item.id === id);

assert.equal(index.accept(event('A', 'turn-1', 'tool-1', 'file', 'running')), true);
assert.equal(index.accept(event('A', 'turn-1', 'tool-1', 'file', 'running')), false);
assert.equal(index.accept(event('B', 'turn-1', 'tool-1', 'command', 'running')), true);
assert.equal(index.accept(event('A', 'turn-1', 'tool-1', 'file', 'completed')), true);
index.hydrate([event('A', 'turn-1', 'tool-1', 'file', 'running')]);
assert.equal(tool('A', 'turn-1', 'tool-1').status, 'completed');
assert.equal(tool('B', 'turn-1', 'tool-1').status, 'running');

assert.equal(index.accept(event('A', 'turn-1', 'tool-2', 'search', 'running')), true);
index.finish('A', 'turn-1', 'completed');
assert.equal(tool('A', 'turn-1', 'tool-2').status, 'failed');
assert.equal(index.accept(event('A', 'turn-1', 'tool-2', 'search', 'running')), false);
index.hydrate([event('A', 'turn-1', 'tool-2', 'search', 'completed')]);
assert.equal(tool('A', 'turn-1', 'tool-2').status, 'completed');

index.finish('B', 'turn-1', 'cancelled');
assert.equal(tool('B', 'turn-1', 'tool-1').status, 'cancelled');
index.hydrate([event('B', 'turn-1', 'tool-1', 'command', 'running')]);
assert.equal(tool('B', 'turn-1', 'tool-1').status, 'cancelled');

assert.equal(index.accept(event('C', 'turn-2', 'tool-4', 'unrecognized', 'running')), false);
assert.equal(index.accept(event('C', 'turn-2', 'tool-5', 'mcp', 'unknown')), false);
assert.equal(index.byTurn('C').size, 0);
console.log('PASS: normalized tool activity, session isolation, stale snapshot, incomplete turn, terminal correction');

assert.deepEqual(toolActionDisplay('read-file', 'command'), { label: 'Read file', screen: 'work-file' });
assert.deepEqual(toolActionDisplay('search-web', 'web'), { label: 'Search web', screen: 'work-browser' });
assert.deepEqual(toolActionDisplay('test', 'command'), { label: 'Run tests', screen: 'work-terminal' });
assert.equal(normalizeToolAction('secret/raw/command'), undefined);
assert.deepEqual(toolActionDisplay('wait', 'command'), { label: 'Wait', screen: 'work-main' });
assert.deepEqual(officeToolDisplay('wait', 'tool'), { label: 'Chờ', screen: 'work-main' });
assert.deepEqual(toolActionDisplay('generic', 'tool'), { label: 'Other tool', screen: 'work-main' });
assert.deepEqual(toolActionDisplay('secret/raw/command', 'command'), { label: 'Run command', screen: 'work-terminal' });
assert.deepEqual(officeToolDisplay('read-file', 'command'), { label: 'Đọc tệp', screen: 'work-file' });
assert.equal(officeToolDisplay('edit-file', 'file').screen, 'work-code');
assert.equal(officeToolDisplay('search-code', 'search').screen, 'work-code');
assert.equal(officeToolDisplay('list-files', 'file').screen, 'work-file');
assert.equal(officeToolDisplay('build', 'command').screen, 'work-terminal');
assert.equal(officeToolDisplay('browser', 'web').screen, 'work-browser');
assert.equal(localizeActivityLabel('Đọc tệp'), 'Read file');
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => 'vi' }, configurable: true });
// Import a fresh document-equivalent locale instance, just as the app reloads
// after changing language, rather than changing cached labels in place.
const viLocaleURL = 'data:text/javascript;base64,' + Buffer.concat([i18nSource, Buffer.from('\n// Vietnamese locale fixture')]).toString('base64');
const viDisplayURL = 'data:text/javascript;base64,' + Buffer.from(displaySource.replace(i18nURL, viLocaleURL)).toString('base64');
const viDisplay = await import(viDisplayURL);
assert.deepEqual(viDisplay.toolActionDisplay('read-file', 'command'), { label: 'Đọc tệp', screen: 'work-file' });
assert.deepEqual(viDisplay.officeToolDisplay('read-file', 'command'), { label: 'Đọc tệp', screen: 'work-file' });
assert.equal(viDisplay.localizeActivityLabel('Đọc tệp'), 'Đọc tệp');
assert.equal(viDisplay.toolActionDisplay('wait', 'command').label, 'Chờ');
assert.equal(viDisplay.localizeActivityLabel('Chờ'), 'Chờ');
delete globalThis.localStorage;
const started = Date.now();
index.accept({ ...event('D', 'turn-3', 'tool-1', 'command', 'running'), toolAction:'read-file', startedAt:started });
index.accept({ ...event('D', 'turn-3', 'tool-2', 'web', 'running'), toolAction:'search-web', startedAt:started+100 });
assert.equal(index.active('D').action, 'search-web');
index.accept({ ...event('D', 'turn-3', 'tool-2', 'web', 'completed'), toolAction:'search-web', startedAt:started+100, updatedAt:started+300 });
assert.equal(index.active('D').action, 'read-file');
index.finish('D','turn-3','completed');
assert.equal(index.active('D'), undefined);
console.log('PASS: safe semantic labels, live screen mapping, overlapping tools, terminal clear');

const step = (id, category, action, status='completed', startedAt=1000, updatedAt=6000) =>
    ({ id, category, action, status, startedAt, updatedAt });
const sample = [
    ...Array.from({length: 9}, (_, i) => step('old-'+i, 'tool', 'generic', 'completed', 1000+i*5000, 6000+i*5000)),
    step('error', 'tool', 'generic', 'failed'),
    step('wait-one', 'command', 'wait'),
    step('wait-two', 'command', 'wait'),
    step('wait-other-category', 'tool', 'wait'),
    step('still-running', 'tool', 'wait', 'running'),
    step('wait-three', 'command', 'wait'),
    {...step('wait-unknown', 'command', 'wait'), updatedAt: undefined},
    step('cancelled', 'command', 'wait', 'cancelled'),
];
const grouped = groupToolActivity(sample);
assert.deepEqual(grouped.map(group => group.tools.length), [9, 1, 2, 1, 1, 2, 1]);
assert.equal(grouped[0].totalDurationMs, 45000);
assert.equal(grouped[2].totalDurationMs, 10000);
assert.equal(grouped[5].totalDurationMs, undefined);
assert.deepEqual(grouped.flatMap(group => group.tools), sample);
assert.equal(grouped[1].tools[0].status, 'failed');
assert.equal(grouped[4].tools[0].status, 'running');
assert.equal(grouped[6].tools[0].status, 'cancelled');
console.log('PASS: adjacent completed grouping, total timing, other categories and incomplete activity remain distinct');

const unsafeDetails = normalizeToolDetails({
    tool:'command_execution', command:'cat private-secret/.env',
    outputPreview:['PASS','password=sk-protected','FAIL [package omitted] 0.1s'], exitCode:1, outputBytes:35,
    failure:'exit', untrusted:'private-secret',
});
assert.equal(unsafeDetails.command, undefined);
assert.equal(unsafeDetails.commandOmitted, true);
assert.equal(unsafeDetails.outputOmitted,true);
assert.deepEqual(unsafeDetails.outputPreview,['PASS','FAIL [package omitted] 0.1s']);
assert.equal(JSON.stringify(unsafeDetails).includes('private-secret'),false);
assert.equal(JSON.stringify(unsafeDetails).includes('sk-protected'),false);
assert.equal(normalizeToolDetails({tool:'private-secret',command:'sleep 5'}),undefined);
index.accept({...event('E','turn-4','tool-1','tool','running'),toolAction:'generic',
    toolDetails:{tool:'tool_call'}});
index.accept({...event('E','turn-4','tool-1','tool','completed'),toolAction:'wait',
    toolDetails:{tool:'clock.wait',waitSeconds:5,outputOmitted:true}});
assert.equal(tool('E','turn-4','tool-1').details.tool,'clock.wait');
assert.equal(tool('E','turn-4','tool-1').action,'wait');
assert.equal(tool('E','turn-4','tool-1').details.waitSeconds,5);
console.log('PASS details privacy, safe preview and semantic enrichment');

assert.equal(chatToolLabel('generic','tool',{tool:'tool_call'}),'Unidentified tool');
assert.equal(chatToolLabel('generic','tool',{tool:'update_plan'}),'Update plan');
assert.equal(chatToolLabel('generic','tool',{tool:'view_image'}),'View image');
assert.equal(chatToolLabel('generic','tool',{tool:'secret-raw'}),'Unidentified tool');
assert.equal(chatToolLabel('terminal','tool',{tool:'write_stdin'}),'Send terminal input');
assert.equal(chatToolLabel('read-file','tool',{tool:'view_image'}),'View image');
assert.equal(chatToolLabel('edit-file','tool',{tool:'apply_patch'}),'Apply patch');
assert.equal(chatToolLabel('git-status','tool',{tool:'local_shell'}),'Check Git status');
for (const name of ['local_shell','write_stdin','view_image','apply_patch','exec','tool_search','update_plan','image_generation']) {
    assert.equal(normalizeToolDetails({tool:name}).tool,name);
}
const distinct = ['update_plan','tool_search','tool_search','image_generation'].map((name,i)=>({
    ...step('native-'+i,'tool','generic'), details: normalizeToolDetails({tool:name}),
}));
assert.deepEqual(groupToolActivity(distinct).map(group=>group.tools.length),[1,2,1]);
console.log('PASS native generic labels, exact detail whitelist and distinct timeline grouping');

const sequence = normalizeToolDetails({tool:'command_execution', commandSteps:['cd','rg --files'], commandOmitted:true});
assert.deepEqual(sequence.commandSteps,['cd','rg --files']);
assert.equal(normalizeToolDetails({tool:'command_execution',commandSteps:['cd','cat private-secret/.env']}).commandSteps,undefined);
assert.equal(normalizeToolDetails({tool:'command_execution',commandSteps:Array(9).fill('ls')}).commandSteps,undefined);
index.accept({...event('F','turn-5','tool-1','command','running'),toolDetails:sequence,toolAction:'list-files'});
index.accept({...event('F','turn-5','tool-1','command','failed'),toolDetails:{tool:'command_execution',exitCode:1,failure:'exit'}});
assert.deepEqual(tool('F','turn-5','tool-1').details.commandSteps,['cd','rg --files']);
const internal = {...step('internal','tool','generic'),details:{tool:'exec',outputOmitted:true}};
const failing = {...internal,id:'failure',status:'failed'};
const active = {...internal,id:'active',status:'running'};
const command = {...step('command','command','list-files'),details:sequence};
const partition = partitionToolActivity([internal,command,failing,active]);
assert.deepEqual(partition.supplemental,[internal]);
assert.deepEqual(partition.visible,[command,failing,active]);
console.log('PASS compound previews survive lifecycle and opaque completed provider calls remain inspectable');
