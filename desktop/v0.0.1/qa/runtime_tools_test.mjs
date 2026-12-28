import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const compiled = await readFile(new URL('../frontend/runtime-tools.js', import.meta.url));
const { ToolActivityIndex } = await import('data:text/javascript;base64,' + compiled.toString('base64'));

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
