import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.crypto ??= webcrypto;
const storage = new Map();
globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
};

const source = readFileSync(new URL('../frontend/runtime-workspace.js', import.meta.url), 'utf8');
const { PaneWorkspace } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const workspace = new PaneWorkspace();
workspace.setRoster(['agent-a', 'agent-b']);
assert.equal(workspace.active(), undefined);
assert.deepEqual([...workspace.openAgentCounts()], []);

workspace.restore([]);
assert.equal(workspace.active().agentId, 'agent-a');
assert.equal(workspace.active().placeholder, true);
workspace.markOpen(workspace.active());
assert.deepEqual([...workspace.openAgentCounts()], [['agent-a', 1]]);
const otherPane = workspace.openNew('agent-b');
const other = workspace.active(otherPane);
assert.deepEqual([...workspace.openAgentCounts()], [['agent-a', 1], ['agent-b', 1]]);

const restored = new PaneWorkspace();
restored.setRoster(['agent-a', 'agent-b']);
restored.restore([]);
assert.deepEqual([...restored.openAgentCounts()], [['agent-a', 1], ['agent-b', 1]]);

workspace.closeTab(workspace.focused(), other.id);
assert.deepEqual([...workspace.openAgentCounts()], [['agent-a', 1]]);
workspace.closeTab(workspace.focused(), workspace.active().id);
assert.deepEqual([...workspace.openAgentCounts()], []);
assert.equal(workspace.active(), undefined);
assert.equal(workspace.focused(), undefined);
const emptyRestored = new PaneWorkspace();
emptyRestored.setRoster(['agent-a', 'agent-b']);
emptyRestored.restore([]);
assert.equal(emptyRestored.active(), undefined);
assert.deepEqual([...emptyRestored.openAgentCounts()], []);

workspace.addPane();
assert.equal(workspace.active().placeholder, true);
assert.deepEqual([...workspace.openAgentCounts()], []);
workspace.setDraft(workspace.active(), 'Draft');
assert.deepEqual([...workspace.openAgentCounts()], [['agent-a', 1]]);

workspace.setRoster([]);
assert.deepEqual([...workspace.openAgentCounts()], []);
assert.equal(workspace.active().agentId, '');
console.log('PASS: placeholder, explicit unsent tab, independent tabs, restore, true empty close and restore, zero roster');
