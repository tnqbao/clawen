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

export function renderMarkdown(target: HTMLElement, text: string): void {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const blocks: HTMLElement[] = [];
    let index = 0;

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
            blocks.push(codeBlock(fence[2], code));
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
            && !openingFence(lines[index]) && !/^\s*(#{1,4}\s|[-+*]\s|\d+\.\s)/.test(lines[index])) {
            prose.push(lines[index++]);
        }

        blocks.push(paragraph(prose));
    }

    target.replaceChildren(...blocks);
}
