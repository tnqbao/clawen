import { formatLocale, translate } from './i18n.js';
import type { TokenUsage } from './runtime-client.js';

export function usageLabel(usage?: TokenUsage): string {
    if (!usage) return '';

    const formatter = new Intl.NumberFormat(formatLocale());
    const fields: [number | undefined, string][] = [
        [usage.inputTokens, usage.inputIncludesCache
            ? translate('token_usage_input_includes_cache')
            : translate('token_usage_uncached_input')],
        [usage.outputTokens, translate('token_usage_output')],
        [usage.cacheReadInputTokens, translate('token_usage_cache_read')],
        [usage.cacheWriteInputTokens, translate('token_usage_cache_write')],
    ];

    const labels: string[] = [];
    for (const [count, label] of fields) {
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) continue;
        labels.push(label + ' ' + formatter.format(count));
    }

    return labels.join(' · ');
}
