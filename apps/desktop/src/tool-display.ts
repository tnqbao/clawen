import { translate, translateFor } from './i18n.js';
import type { TranslationKey } from './translations.js';
import type { ToolAction, ToolCategory, ToolDetails } from './runtime-client.js';

export type WorkScreen = 'work-main' | 'work-file' | 'work-browser' | 'work-app' | 'work-windows' | 'work-code' | 'work-terminal';

type ToolDisplay = { label: string; screen: WorkScreen };
type ToolMetadata = { key: TranslationKey; screen: WorkScreen };

const defaultKey = 'tool_display_processing_request' as const;
export const DEFAULT_ACTIVITY_LABEL = translateFor('vi', defaultKey);

const byAction: Record<Exclude<ToolAction, 'generic'>, ToolMetadata> = {
    'list-files': { key: 'tool_display_list_files', screen: 'work-file' },
    'read-file': { key: 'tool_display_read_file', screen: 'work-file' },
    'search-code': { key: 'tool_display_search_code', screen: 'work-code' },
    'git-status': { key: 'tool_display_check_git_status', screen: 'work-terminal' },
    'git-diff': { key: 'tool_display_view_changes', screen: 'work-code' },
    'git-log': { key: 'tool_display_view_git_history', screen: 'work-terminal' },
    test: { key: 'tool_display_run_tests', screen: 'work-terminal' },
    build: { key: 'tool_display_build_project', screen: 'work-terminal' },
    terminal: { key: 'tool_display_run_command', screen: 'work-terminal' },
    wait: { key: 'tool_display_wait', screen: 'work-main' },
    'edit-file': { key: 'tool_display_edit_file', screen: 'work-code' },
    'search-web': { key: 'tool_display_search_web', screen: 'work-browser' },
    browser: { key: 'tool_display_browse_web', screen: 'work-browser' },
    app: { key: 'tool_display_use_app', screen: 'work-app' },
    mcp: { key: 'tool_display_mcp_tool', screen: 'work-app' },
};

const byCategory: Record<ToolCategory, ToolMetadata> = {
    command: byAction.terminal,
    file: { key: 'tool_display_work_with_files', screen: 'work-file' },
    search: { key: 'tool_display_search', screen: 'work-browser' },
    web: byAction.browser,
    mcp: byAction.mcp,
    tool: { key: 'tool_display_other_tool', screen: 'work-main' },
};

export function normalizeToolAction(action: unknown): ToolAction | undefined {
    if (action === 'generic') return action;
    if (typeof action === 'string' && Object.hasOwn(byAction, action)) return action as ToolAction;

    return undefined;
}

function metadata(action: unknown, category: ToolCategory): ToolMetadata {
    const safeAction = normalizeToolAction(action);
    if (safeAction && safeAction !== 'generic') return byAction[safeAction];

    return byCategory[category];
}

export function toolActionDisplay(action: unknown, category: ToolCategory): ToolDisplay {
    const { key, screen } = metadata(action, category);
    return { label: translate(key), screen };
}

// Office uses a fixed, whitelisted protocol label independent of UI language.
export function officeToolDisplay(action: unknown, category: ToolCategory): ToolDisplay {
    const { key, screen } = metadata(action, category);
    return { label: translateFor('vi', key), screen };
}

const canonicalLabels = new Map<string, TranslationKey>(
    [...Object.values(byAction), ...Object.values(byCategory)].map(({ key }) => [translateFor('vi', key), key]),
);
canonicalLabels.set(translateFor('vi', defaultKey), defaultKey);
canonicalLabels.set('Công cụ', 'tool_display_other_tool');

export function localizeActivityLabel(canonical?: string): string {
    return translate((canonical && canonicalLabels.get(canonical)) || defaultKey);
}

export function toolActionLabel(action: unknown, category: ToolCategory): string {
    return toolActionDisplay(action, category).label;
}

export function toolActionScreen(action: unknown, category: ToolCategory): WorkScreen {
    return toolActionDisplay(action, category).screen;
}

const detailTools = new Set([
    'command_execution', 'file_change', 'mcp_tool_call', 'web_search', 'browser_use', 'browser_action',
    'tool_call', 'collab_tool_call', 'app_tool_call', 'sleep', 'wait', 'clock.wait', 'functions.wait',
    'functions.exec', 'functions.exec_command', 'exec_command', 'shell_command', 'terminal.exec', 'shell', 'terminal',
    'local_shell', 'write_stdin', 'view_image', 'apply_patch', 'exec', 'tool_search', 'update_plan', 'image_generation',
    'Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Grep', 'Glob', 'WebSearch', 'WebFetch', 'mcp_tool', 'other_tool',
]);

// Defense in depth: only the backend's closed vocabulary is accepted into
// the DOM, including synthetic preview and stale history bindings.
const nativeToolLabels: Readonly<Record<string, TranslationKey>> = {
    local_shell: 'tool_display_run_shell_command',
    write_stdin: 'tool_display_send_terminal_input',
    view_image: 'tool_display_view_image',
    apply_patch: 'tool_display_apply_patch',
    exec: 'tool_display_execute_tool',
    tool_search: 'tool_display_find_tools',
    update_plan: 'tool_display_update_plan',
    image_generation: 'tool_display_generate_image',
};

function nativeToolName(detail: ToolDetails | undefined): string | undefined {
    return detail && Object.hasOwn(nativeToolLabels, detail.tool) ? detail.tool : undefined;
}

function preciseNativeName(action: unknown, detail: ToolDetails | undefined): string | undefined {
    const name = nativeToolName(detail);
    const safeAction = normalizeToolAction(action);
    if (!name) return undefined;
    if (!safeAction || safeAction === 'generic') return name;
    if (name === 'write_stdin' && safeAction === 'terminal') return name;
    if (name === 'view_image' && safeAction === 'read-file') return name;
    if (name === 'apply_patch' && safeAction === 'edit-file') return name;

    return undefined;
}

/** A chat-only key keeps distinct known native calls separate without trusting raw names. */
export function chatToolKey(action: unknown, category: ToolCategory, detail?: ToolDetails): string {
    const nativeName = preciseNativeName(action, detail);
    if (nativeName) return nativeName;

    const safeAction = normalizeToolAction(action);
    return safeAction && safeAction !== 'generic' ? safeAction : category;
}

export function chatToolLabel(action: unknown, category: ToolCategory, detail?: ToolDetails): string {
    const nativeName = preciseNativeName(action, detail);
    const safeAction = normalizeToolAction(action);
    if (nativeName) return translate(nativeToolLabels[nativeName]);
    if (category === 'tool' && (!safeAction || safeAction === 'generic')) return translate('tool_display_unidentified_tool');

    return toolActionLabel(action, category);
}

const detailCommands = new Set([
    'cd', 'ls', 'ls -l', 'ls -a', 'ls -la', 'ls -al', 'tree', 'find', 'fd', 'cat', 'head', 'tail', 'less', 'more',
    'sed -n', 'rg', 'rg --files', 'grep', 'ag', 'git status', 'git status --short', 'git status -s', 'git diff', 'git diff --stat', 'git log', 'git show',
    'go test', 'go test ./...', 'go build', 'go build ./...',
    'npm test', 'npm run test', 'npm run build', 'npm build', 'pnpm test', 'pnpm run test', 'pnpm run build', 'pnpm build',
    'yarn test', 'yarn run test', 'yarn run build', 'yarn build', 'bun test', 'bun run test', 'bun run build', 'bun build',
    'cargo test', 'cargo build', 'make test', 'make build', 'make compile', 'make package', 'mvn test', 'mvn package', 'mvn compile', 'gradle test', 'gradle build',
    'pytest', 'jest', 'vitest', 'ctest', 'python -m pytest', 'python3 -m pytest', 'python -m unittest', 'python3 -m unittest',
    'tsc', 'gcc', 'g++', 'clang', 'cmake', 'ninja', 'pwd', 'echo', 'printf', 'whoami', 'date',
]);
const safeDelay = /^(?:sleep(?: (?:[0-9]{1,5}(?:\.[0-9]{1,3})?|\.[0-9]{1,3})[smhd]?){1,4}|Start-Sleep(?: -(?:Seconds|Milliseconds))? (?:[0-9]{1,5}(?:\.[0-9]{1,3})?|\.[0-9]{1,3}))$/;
const safePackageResult = /^(?:ok|FAIL|\?) \[package omitted\](?: (?:[0-9]{1,6}(?:\.[0-9]{1,4})?s|\[no test files\]|\(cached\)|\[build failed\]))?$/;
const safeStatusLine = /^[ MADRCU?!]{2} \[path omitted\]$/;
const safeTestSummary = /^(?:[0-9]{1,6} (?:passed|failed|skipped|errors?|xfailed|xpassed))(?:, [0-9]{1,6} (?:passed|failed|skipped|errors?|xfailed|xpassed)){0,5} in [0-9]{1,6}(?:\.[0-9]{1,4})?s$/;

function exactMatch(pattern: RegExp, value: string): boolean {
    // JS's $ can match before a trailing newline; reject it explicitly.
    return !/[\r\n]/.test(value) && pattern.test(value);
}

function safeOutputLine(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 160 && (value === 'PASS' || value === 'FAIL' || ['Permission denied', 'Command not found', 'No such file or directory', 'Access is denied'].includes(value) ||
        exactMatch(safePackageResult, value) || exactMatch(safeStatusLine, value) || exactMatch(safeTestSummary, value));
}

function boundedInt(value: unknown, min: number, max: number): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

export function normalizeToolDetails(value: unknown): ToolDetails | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const detail = value as Partial<ToolDetails>;
    if (typeof detail.tool !== 'string' || !detailTools.has(detail.tool)) return undefined;
    const safeCommand = (value: unknown): value is string => typeof value === 'string' && value.length <= 100 &&
        (detailCommands.has(value) || exactMatch(safeDelay, value));
    const command = safeCommand(detail.command) ? detail.command : undefined;
    const commandSteps = Array.isArray(detail.commandSteps) && detail.commandSteps.length >= 2 &&
        detail.commandSteps.length <= 8 && detail.commandSteps.every(safeCommand) ? detail.commandSteps : undefined;
    const output = Array.isArray(detail.outputPreview) ? detail.outputPreview.slice(0,6).filter(safeOutputLine) : undefined;
    const waitSeconds = typeof detail.waitSeconds === 'number' && Number.isFinite(detail.waitSeconds) &&
        detail.waitSeconds >= 0 && detail.waitSeconds <= 3600 ? detail.waitSeconds : undefined;
    const failure = detail.failure === 'exit' || detail.failure === 'provider' || detail.failure === 'cancelled' ||
        detail.failure === 'missing-result' ? detail.failure : undefined;
    return {
        tool: detail.tool, command, commandSteps, commandOmitted: detail.commandOmitted === true || (!!detail.command && !command) ||
            (!!detail.commandSteps && !commandSteps),
        waitSeconds, exitCode: boundedInt(detail.exitCode, -2147483648, 2147483647),
        outputBytes: boundedInt(detail.outputBytes, 0, 8 << 20), outputLines: boundedInt(detail.outputLines, 0, 8 << 20),
        outputPreview: output, outputOmitted: detail.outputOmitted === true ||
            (Array.isArray(detail.outputPreview) && output?.length !== detail.outputPreview.length),
        resultCount: boundedInt(detail.resultCount, 0, 8 << 20), failure,
    };
}

export function mergeToolDetails(previous: ToolDetails | undefined, incoming: ToolDetails | undefined): ToolDetails | undefined {
    if (!incoming) return previous;
    if (!previous) return incoming;
    const result = { ...previous };
    if (previous.tool === 'tool_call' && incoming.tool !== 'tool_call') result.tool = incoming.tool;
    result.command = previous.command ?? incoming.command;
    result.commandSteps = previous.commandSteps ?? incoming.commandSteps;
    result.commandOmitted ||= incoming.commandOmitted;
    result.waitSeconds ??= incoming.waitSeconds;
    result.exitCode = incoming.exitCode ?? previous.exitCode;
    if (incoming.outputBytes !== undefined) {
        result.outputBytes = incoming.outputBytes;
        result.outputLines = incoming.outputLines;
        result.outputPreview = incoming.outputPreview;
        result.outputOmitted = incoming.outputOmitted;
    } else {
        result.outputOmitted ||= incoming.outputOmitted;
    }
    result.resultCount = incoming.resultCount ?? previous.resultCount;
    result.failure = incoming.failure ?? previous.failure;
    return result;
}
