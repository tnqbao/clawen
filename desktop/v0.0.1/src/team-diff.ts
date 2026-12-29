type DiffKind = 'context' | 'add' | 'remove';

interface DiffBlock {
    kind: DiffKind;
    text: string;
}

export interface UnifiedDiff {
    beforeLines: number;
    afterLines: number;
    additions: number;
    deletions: number;
    blocks: DiffBlock[];
}

// Bound matrix memory/work. Large unrelated changes remain an exact whole-range
// replacement instead of dropping lines or blocking the UI.
const MAX_MATRIX_CELLS = 1_000_000;

function lines(text: string): string[] {
    return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

function markedLine(line: string, kind: DiffKind): string {
    const prefix = kind === 'add' ? '+' : kind === 'remove' ? '-' : ' ';
    const newline = line.endsWith('\n');
    const body = newline ? line.slice(0, -1) : line;
    return prefix + body.replace(/\r/g, '␍') + (newline ? '' : '\n\\ No newline at end of file') + '\n';
}

export function unifiedDiff(before: string, after: string): UnifiedDiff {
    const oldLines = lines(before);
    const newLines = lines(after);
    const result: UnifiedDiff = {
        beforeLines: oldLines.length, afterLines: newLines.length,
        additions: 0, deletions: 0, blocks: [],
    };
    const chunks: {kind: DiffKind; lines: string[]}[] = [];
    function append(kind: DiffKind, line: string): void {
        if (kind === 'add') result.additions++;
        if (kind === 'remove') result.deletions++;
        const last = chunks.at(-1);
        if (last?.kind === kind) last.lines.push(markedLine(line, kind));
        else chunks.push({ kind, lines: [markedLine(line, kind)] });
    }

    let start = 0;
    while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
        append('context', oldLines[start++]);
    }
    let oldEnd = oldLines.length;
    let newEnd = newLines.length;
    while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
        oldEnd--;
        newEnd--;
    }

    const rows = oldEnd - start + 1;
    const cols = newEnd - start + 1;
    if (rows > 1 && cols > 1 && rows * cols <= MAX_MATRIX_CELLS) {
        const matrix = new Uint32Array(rows * cols);
        const at = (row: number, column: number) => row * cols + column;
        for (let row = rows - 2; row >= 0; row--) {
            for (let col = cols - 2; col >= 0; col--) {
                matrix[at(row, col)] = oldLines[start + row] === newLines[start + col]
                    ? 1 + matrix[at(row + 1, col + 1)]
                    : Math.max(matrix[at(row + 1, col)], matrix[at(row, col + 1)]);
            }
        }

        let row = 0;
        let col = 0;
        while (row < rows - 1 || col < cols - 1) {
            if (row < rows - 1 && col < cols - 1 && oldLines[start + row] === newLines[start + col]) {
                append('context', oldLines[start + row++]);
                col++;
            } else if (row < rows - 1 && (col === cols - 1 || matrix[at(row + 1, col)] >= matrix[at(row, col + 1)])) {
                append('remove', oldLines[start + row++]);
            } else append('add', newLines[start + col++]);
        }
    } else {
        for (let index = start; index < oldEnd; index++) append('remove', oldLines[index]);
        for (let index = start; index < newEnd; index++) append('add', newLines[index]);
    }

    for (let index = oldEnd; index < oldLines.length; index++) append('context', oldLines[index]);
    result.blocks = chunks.map(chunk => ({ kind: chunk.kind, text: chunk.lines.join('') }));
    return result;
}
