import assert from 'node:assert/strict';

const language = process.argv[2] === 'vi' ? 'vi' : 'en';
Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: () => language },
    configurable: true,
});

const { usageLabel } = await import('../frontend/token-usage.js');
const t = (en, vi) => language === 'vi' ? vi : en;

assert.equal(usageLabel(), '');
assert.equal(usageLabel({ inputIncludesCache: true }), '');
assert.equal(usageLabel({ inputIncludesCache: true, inputTokens: -1, outputTokens: 0.5, cacheReadInputTokens: Number.MAX_SAFE_INTEGER + 1 }), '');
assert.equal(usageLabel({ inputIncludesCache: true, inputTokens: 1200, outputTokens: 0, cacheReadInputTokens: 200 }),
    t('Input (includes cache) 1,200 · Output 0 · Cache read 200', 'Đầu vào (gồm cache) 1.200 · Đầu ra 0 · Đọc cache 200'));
assert.equal(usageLabel({ inputIncludesCache: false, inputTokens: 1, cacheReadInputTokens: 100, cacheWriteInputTokens: 0 }),
    t('Uncached input 1 · Cache read 100 · Cache write 0', 'Đầu vào chưa cache 1 · Đọc cache 100 · Ghi cache 0'));

console.log('Token usage label PASS:', language);
