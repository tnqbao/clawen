import { codeBlock } from './runtime-code.js';

// Render a deliberately small Markdown subset. Raw HTML stays plain text;
// provider output is never inserted into innerHTML or interpreted as scripts.
function inline(text: string): DocumentFragment {
    const fragment = document.createDocumentFragment();
    const tokens = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
    let start = 0;

    for (const token of text.matchAll(tokens)) {
        const index = token.index ?? start;
        fragment.append(document.createTextNode(text.slice(start, index)));
        const code = token[0].startsWith('`');
        const node = document.createElement(code ? 'code' : 'strong');
        node.textContent = code ? token[0].slice(1, -1) : token[0].slice(2, -2);
        fragment.append(node);
        start = index + token[0].length;
    }

    fragment.append(document.createTextNode(text.slice(start)));
    return fragment;
}

function paragraph(lines: string[]): HTMLElement {
    const node = document.createElement('p');
    lines.forEach((line, index) => {
        if (index) node.append(document.createElement('br'));
        node.append(inline(line));
    });
    return node;
}

function openingFence(line: string): RegExpMatchArray | null {
    return line.match(/^\s*(`{3,}|~{3,})[ \t]*([\w+#.-]*)[ \t]*(?:[^`~]*)$/);
}

function closingFence(line: string, marker: string): boolean {
    const candidate = line.trim();
    return candidate.length >= marker.length && [...candidate].every(char => char === marker[0]);
}

type Alignment = 'left' | 'center' | 'right';

function tableRow(line: string): string[] | undefined {
    const cells: string[] = [];
    let cell = '';
    let code = false;

    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '\\' && line[i + 1] === '|') {
            cell += '|';
            i++;
            continue;
        }
        if (char === '`') code = !code;
        if (char === '|' && !code) {
            cells.push(cell.trim());
            cell = '';
        } else cell += char;
    }

    if (!cells.length) return;
    cells.push(cell.trim());
    if (line.trimStart().startsWith('|')) cells.shift();
    if (line.trimEnd().endsWith('|') && cells.at(-1) === '') cells.pop();
    return cells.length ? cells : undefined;
}

function tableHeader(lines: string[], index: number): { header: string[]; alignment: Alignment[] } | undefined {
    const header = tableRow(lines[index]);
    const separator = index + 1 < lines.length ? tableRow(lines[index + 1]) : undefined;
    if (!header || !separator || header.length !== separator.length || header.length > 32) return;
    if (!separator.every(cell => /^:?-{3,}:?$/.test(cell))) return;
    const alignment = separator.map<Alignment>(cell => {
        if (cell.startsWith(':') && cell.endsWith(':')) return 'center';
        return cell.endsWith(':') ? 'right' : 'left';
    });
    return { header, alignment };
}

function renderTable(lines: string[], index: number, definition: NonNullable<ReturnType<typeof tableHeader>>): { node: HTMLElement; next: number } {
    const wrapper = document.createElement('div');
    wrapper.className = 'runtime-table-scroll';
    const table = document.createElement('table');
    const head = document.createElement('thead');
    const body = document.createElement('tbody');

    function row(cells: string[], heading: boolean): HTMLTableRowElement {
        const tr = document.createElement('tr');
        definition.alignment.forEach((alignment, column) => {
            const td = document.createElement(heading ? 'th' : 'td');
            if (heading) td.setAttribute('scope', 'col');
            td.style.textAlign = alignment;
            td.append(inline(cells[column] || ''));
            tr.append(td);
        });
        return tr;
    }

    head.append(row(definition.header, true));
    let next = index + 2;
    while (next < lines.length) {
        const cells = tableRow(lines[next]);
        if (!cells || cells.length > definition.header.length || openingFence(lines[next])) break;
        body.append(row(cells, false));
        next++;
    }
    table.append(head, body);
    wrapper.append(table);
    return {node: wrapper, next};
}

export function renderMarkdown(target: HTMLElement, text: string, compactCode?: { id: string; opened: ReadonlySet<string> }): void {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const blocks: HTMLElement[] = [];
    let index = 0;
    let codeIndex = 0;

    while (index < lines.length) {
        const line = lines[index];

        if (!line.trim()) {
            index++;
            continue;
        }

        const fence = openingFence(line);
        if (fence) {
            const code: string[] = [];
            index++;

            while (index < lines.length && !closingFence(lines[index], fence[1])) code.push(lines[index++]);

            if (index < lines.length) index++;
            const key = compactCode && compactCode.id + ':' + codeIndex++;
            blocks.push(codeBlock(fence[2], code, key && compactCode
                ? { key, open: compactCode.opened.has(key) }
                : undefined));
            continue;
        }

        const table = tableHeader(lines, index);
        if (table) {
            const result = renderTable(lines, index, table);
            blocks.push(result.node);
            index = result.next;
            continue;
        }

        const heading = line.match(/^(#{1,4})\s+(.+)$/);
        if (heading) {
            const node = document.createElement('h' + Math.min(heading[1].length + 2, 6));
            node.append(inline(heading[2]));
            blocks.push(node);
            index++;
            continue;
        }

        const list = line.match(/^\s*(-|\*|\+|\d+\.)\s+(.+)$/);
        if (list) {
            const ordered = /\d/.test(list[1]);
            const node = document.createElement(ordered ? 'ol' : 'ul');
            const itemPattern = ordered ? /^\s*\d+\.\s+(.+)$/ : /^\s*[-+*]\s+(.+)$/;

            while (index < lines.length) {
                const item = lines[index].match(itemPattern);
                if (!item) break;

                const li = document.createElement('li');
                li.append(inline(item[1]));
                node.append(li);
                index++;
            }

            blocks.push(node);
            continue;
        }

        const prose = [line];
        index++;
        while (index < lines.length && lines[index].trim()
            && !openingFence(lines[index]) && !tableHeader(lines, index)
            && !/^\s*(#{1,4}\s|[-+*]\s|\d+\.\s)/.test(lines[index])) {
            prose.push(lines[index++]);
        }

        blocks.push(paragraph(prose));
    }

    target.replaceChildren(...blocks);
}
