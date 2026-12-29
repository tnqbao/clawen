import { locale, t } from './i18n.js';
import type { TokenUsage } from './runtime-client.js';

export function usageLabel(usage?: TokenUsage): string {
    if (!usage) return '';

    const formatter = new Intl.NumberFormat(locale() === 'vi' ? 'vi-VN' : 'en-US');
    const fields: [number | undefined, string][] = [
        [usage.inputTokens, usage.inputIncludesCache
            ? t('Input (includes cache)', 'Đầu vào (gồm cache)')
            : t('Uncached input', 'Đầu vào chưa cache')],
        [usage.outputTokens, t('Output', 'Đầu ra')],
        [usage.cacheReadInputTokens, t('Cache read', 'Đọc cache')],
        [usage.cacheWriteInputTokens, t('Cache write', 'Ghi cache')],
    ];

    const labels: string[] = [];
    for (const [count, label] of fields) {
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) continue;
        labels.push(label + ' ' + formatter.format(count));
    }

    return labels.join(' · ');
}
