
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { translations } from '../frontend/translations.js';
import { translateFor } from '../frontend/i18n.js';

const nativeTranslations = Object.fromEntries(Object.entries(translations).filter(([key]) => key.startsWith('native_')));

const files = [
    'frontend/index.html',
    'frontend/office/index.html',
    'frontend/office-window.html',
    'frontend/terminal.html',
    'frontend/office/app.js',
    'src/office-header.ts',
    'src/office-window.ts',
    'src/terminal.ts',
];
const root = new URL('../', import.meta.url);
const referenced = new Set();

for (const file of files) {
    const source = fs.readFileSync(new URL(file, root), 'utf8');
    assert(!/\bdata-vi(?:-[\w-]+)?=/.test(source), file + ': legacy static label');
    assert(!/\bt\s*\(\s*['"\x60]/.test(source), file + ': inline translation');
    for (const match of source.matchAll(/native_(?:shell|terminal|office)_[a-z0-9_]+/g)) {
        referenced.add(match[0]);
        assert(Object.hasOwn(nativeTranslations, match[0]), file + ': missing ' + match[0]);
    }
}

const placeholders = value => [...new Set([...value.matchAll(/\{([A-Za-z_]\w*)\}/g)].map(match => match[1]))].sort();

for (const [key, pair] of Object.entries(nativeTranslations)) {
    assert(referenced.has(key), 'Unused native translation: ' + key);
    assert.deepEqual(translations[key], pair, 'Catalog not registered: ' + key);
    assert(pair.en.trim() && pair.vi.trim(), 'Missing translation: ' + key);
    assert.deepEqual(placeholders(pair.en), placeholders(pair.vi), 'Placeholder mismatch: ' + key);
}

assert.equal(translateFor('en', 'native_shell_direct_messages'), 'Direct messages');
assert.equal(translateFor('vi', 'native_shell_direct_messages'), 'Tin nhắn trực tiếp');
assert.equal(translateFor('en', 'native_office_working_count', { count: 2 }), '2 working');
assert.equal(translateFor('vi', 'native_office_coordinating_count', { count: 2 }), '2 đang điều phối');
assert.equal(translateFor('en', 'native_office_desk_occupancy', { occupied: 2, total: 4 }), '2 / 4 desks');
assert.equal(translateFor('vi', 'native_office_desk_occupancy', { occupied: 2, total: 4 }), '2 / 4 bàn');
assert.equal(translateFor('vi', 'native_terminal_choose_directory'), 'Chọn thư mục');
assert(translateFor('en', 'native_terminal_remote_ended_with_exit', { exit: 42 }).includes('(42)'));
assert(translateFor('vi', 'native_terminal_remote_ended_with_exit', { exit: 42 }).includes('(42)'));

console.log('PASS: native shell/office/terminal keys, EN/VI parity, interpolation and static labels');
