import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { translations } from '../frontend/translations.js';

const root = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8');
const en = JSON.parse(read('src/locales/en.json'));
const vi = JSON.parse(read('src/locales/vi.json'));
assert.deepEqual(Object.keys(en).sort(), Object.keys(vi).sort());

const sources = fs.readdirSync(new URL('src/', root)).filter(file => file.endsWith('.ts'));
const known = new Set(Object.keys(en));
const refs = new Set();
for (const file of sources) {
    const text = read('src/' + file);
    const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    function walk(node) {
        if (ts.isCallExpression(node) && node.expression.getText(ast) === 't') {
            assert.fail(file + ': legacy inline t() call');
        }
        if (ts.isStringLiteralLike(node) && known.has(node.text)) refs.add(node.text);
        if (ts.isCallExpression(node) && ['translate', 'translateFor'].includes(node.expression.getText(ast))) {
            const key = node.arguments[node.expression.getText(ast) === 'translateFor' ? 1 : 0];
            if (key && ts.isStringLiteralLike(key)) assert(known.has(key.text), file + ': missing ' + key.text);
        }
        ts.forEachChild(node, walk);
    }
    walk(ast);
}
for (const file of ['frontend/index.html', 'frontend/office/index.html', 'frontend/office-window.html', 'frontend/terminal.html', 'frontend/office/app.js']) {
    const text = read(file);
    for (const key of text.matchAll(/['"]([a-z][a-z0-9]*(?:_[a-z0-9]+)+)['"]/g)) {
        if (known.has(key[1])) refs.add(key[1]);
    }
    assert(!/\bdata-vi(?:-[\w-]+)?=/.test(text), file + ': legacy static translation');
}
for (const key of known) {
    assert.equal(translations[key].en, en[key]);
    assert.equal(translations[key].vi, vi[key]);
    assert(refs.has(key), 'Unused translation: ' + key);
}

for (const language of ['en', 'vi']) {
    const code = `import assert from 'node:assert/strict';
        Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => '${language}' }, configurable: true });
        globalThis.window = {};
        const { errorText } = await import('./frontend/runtime-client.js');
        const { translate } = await import('./frontend/i18n.js');
        assert.equal(errorText('select and test a saved remote workspace host'), translate('runtime_client_error_remote_unavailable'));
        assert.equal(errorText('Team runtime is closed.'), translate('runtime_client_error_team_closed'));
        assert.equal(errorText('Unknown provider error /fixture/user-title'), 'Unknown provider error /fixture/user-title');`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
}
console.log('PASS all keyed locale references, EN/VI parity, known failure localization and unknown content intact');
