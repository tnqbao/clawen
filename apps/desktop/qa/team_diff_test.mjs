import assert from 'node:assert/strict';
import { unifiedDiff } from '../frontend/team-diff.js';

const simple = unifiedDiff('alpha\nold\nomega\n', 'alpha\nnew\nomega\n');
assert.deepEqual([simple.beforeLines, simple.afterLines, simple.additions, simple.deletions], [3, 3, 1, 1]);
assert.deepEqual(simple.blocks.map(block => block.text), [' alpha\n', '-old\n', '+new\n', ' omega\n']);

const trailing = unifiedDiff('hello\r\n', 'hello');
assert.equal(trailing.blocks[0].text, '-hello␍\n');
assert.equal(trailing.blocks[1].text, '+hello\n\\ No newline at end of file\n');
assert.equal(unifiedDiff('', '🙂\n').additions, 1);
assert.equal(unifiedDiff('x\n\n', '').deletions, 2);
assert.deepEqual(unifiedDiff('same\n', 'same\n').blocks, [{kind:'context',text:' same\n'}]);

// Large unlike ranges use bounded, exact replacement rather than truncation.
const oldLines = Array.from({length:2000}, (_,index)=>'old'+index+'\n').join('');
const newLines = Array.from({length:2000}, (_,index)=>'new'+index+'\n').join('');
const large = unifiedDiff('keep\n'+oldLines+'end\n', 'keep\n'+newLines+'end\n');
assert.equal(large.additions, 2000);
assert.equal(large.deletions, 2000);
assert.equal(large.blocks[1].text, oldLines.replace(/^/gm,'-').slice(0,-1));
assert.equal(large.blocks[2].text, newLines.replace(/^/gm,'+').slice(0,-1));
assert.equal(large.blocks.at(-1).text, ' end\n');
console.log('PASS exact bounded unified diff: context, counts, blank lines, Unicode, CR/newline, large replacement');
