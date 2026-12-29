import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
const source = readFileSync(new URL('../frontend/office/runtime-presence.js', import.meta.url), 'utf8');
const {normalizeRoster, entertainmentScreen, isEntertainmentKey} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const manifest = JSON.parse(readFileSync(new URL('../frontend/office/screens/manifest.json', import.meta.url), 'utf8'));
const games = manifest.games.map(game => game.id);
for (const [key, alias] of [['code','game-12'], ['terminal','game-10']]) {
    const item = manifest.work[key];
    assert.equal(item.id, 'work-' + key);
    assert.equal(item.file, manifest.games.find(game => game.id === alias).file);
    assert(existsSync(new URL('../frontend/office/screens/' + item.file, import.meta.url)));
    const [agent] = normalizeRoster([{id: 'a', status: 'running', screenKey: item.id}]);
    assert.equal(agent.screenKey, item.id);
}
const picks = new Set(Array.from({length: 64}, (_, index) => entertainmentScreen(games, index)));
assert.equal(picks.size, 13);
for (const key of ['game-10','game-11','game-12']) {
    assert.equal(isEntertainmentKey(key), false);
    assert.equal(picks.has(key), false);
}
assert.equal(entertainmentScreen(['game-10','work-code'],0), null);
console.log('PASS work code/terminal aliases, runtime allowlist, no work previews in random leisure');
