import { translate } from './i18n.js';

const TITLE_LENGTH = 54;

// Keep a readable local title without an extra provider request. Do not alter
// the actual message or use a prompt fragment as instructions.
export function conversationTitle(prompt: string): string {
    const first = prompt.trim().split(/\r?\n/).find(line => line.trim()) || '';
    const clean = first.replace(/^\s*(?:[-*#>]+\s+|\d+\.\s+)/, '').replace(/\s+/g, ' ').replace(/^[?!.,;:]+\s*/u, '').trim();
    if (!/[\p{L}\p{N}]/u.test(clean)) return '';

    const focused = clean.replace(/^(?:hi|hey|hello|ê|alo|hơ hơ|hớ hớ|giúp tao|giúp tôi|please)[,!:?.\s]+/iu, '').trim();
    const title = (focused || clean).replace(/[?!.,;:]+$/u, '').trim();
    if (/^(?:hi|hello|hey|xin chào|chào|alo|hơ hơ|hớ hớ|ê)$/iu.test(title)) return translate('conversation_title_greeting');
    const chars = Array.from(title);
    if (chars.length <= TITLE_LENGTH) return title;

    const excerpt = chars.slice(0, TITLE_LENGTH - 1).join('');
    const boundary = excerpt.lastIndexOf(' ');
    return (boundary >= TITLE_LENGTH / 2 ? excerpt.slice(0, boundary) : excerpt).trimEnd() + '…';
}
