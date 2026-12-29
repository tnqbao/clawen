import { hostExamples, hostText } from './host-strings.js';
import type { Host, HostKind, HostProfile, ProbeResult, RemoteHostKind } from './host-settings.js';
import { setupElement as node, setupButton as button } from './setup-elements.js';

export const DEFAULT_SSH_PORT = 22;

const remoteKinds = ['wsl', 'ssh'] as const;

const kindLabels: Record<HostKind, string> = {
    local: hostText.local,
    wsl: 'WSL',
    ssh: 'SSH',
};

const probeLabels: Record<ProbeResult['status'], string> = {
    path_reachable: hostText.reachable,
    helper_missing: hostText.helperMissing,
    timeout: hostText.timedOut,
    unreachable: hostText.unreachable,
};

export function probeLabel(result: ProbeResult): string {
    return probeLabels[result.status];
}

function action(label: string, handler: () => void, disabled: boolean, primary = false): HTMLButtonElement {
    const control = button(label, primary ? 'setup-primary' : 'setup-secondary');
    control.disabled = disabled;
    control.addEventListener('click', handler);
    return control;
}

interface FieldOptions {
    placeholder?: string;
    type?: 'text' | 'number';
}

function field(
    label: string,
    value: string,
    update: (value: string) => void,
    disabled: boolean,
    options: FieldOptions = {},
): HTMLLabelElement {
    const wrapper = node('label', 'host-field');
    const input = node('input');

    input.type = options.type ?? 'text';
    input.value = value;
    input.placeholder = options.placeholder ?? '';
    input.disabled = disabled;
    input.addEventListener('input', () => update(input.value));

    wrapper.append(node('span', '', label), input);
    return wrapper;
}

interface EditorActions {
    changeKind(kind: RemoteHostKind): void;
    discover(): void;
    chooseDistribution(distribution: string): void;
    cancel(): void;
    save(): void;
}

function connectionType(
    profile: HostProfile,
    busy: boolean,
    changeKind: EditorActions['changeKind'],
): HTMLLabelElement {
    const wrapper = node('label', 'host-field');
    const select = node('select');

    for (const kind of remoteKinds) {
        const option = node('option', '', kindLabels[kind]);
        option.value = kind;
        select.append(option);
    }

    select.value = profile.kind;
    select.disabled = busy;
    select.addEventListener('change', () => {
        const selected = remoteKinds.find(kind => kind === select.value);
        if (selected) changeKind(selected);
    });

    wrapper.append(node('span', '', hostText.connectionType), select);
    return wrapper;
}

function wslFields(
    profile: HostProfile,
    distributions: readonly string[],
    busy: boolean,
    actions: EditorActions,
): HTMLElement[] {
    const distribution = field(
        hostText.distribution, profile.distribution ?? '',
        value => { profile.distribution = value; }, busy, { placeholder: hostExamples.distribution },
    );
    const discover = action(hostText.discoverWSL, actions.discover, busy);

    if (!distributions.length) return [distribution, discover];

    const choices = node('div', 'host-actions');
    for (const name of distributions) {
        choices.append(action(name, () => actions.chooseDistribution(name), busy));
    }

    return [distribution, discover, choices];
}

function sshFields(profile: HostProfile, busy: boolean): HTMLElement[] {
    return [
        field(
            hostText.hostAddress, profile.host ?? '',
            value => { profile.host = value; }, busy, { placeholder: hostExamples.host },
        ),
        field(
            hostText.sshUser, profile.user ?? '',
            value => { profile.user = value; }, busy, { placeholder: hostExamples.user },
        ),
        field(
            hostText.port, String(profile.port ?? DEFAULT_SSH_PORT),
            value => { profile.port = Number(value); }, busy,
            { placeholder: String(DEFAULT_SSH_PORT), type: 'number' },
        ),
        node('p', 'setup-muted', hostText.sshHelp),
    ];
}

export function renderHostEditor(
    profile: HostProfile,
    distributions: readonly string[],
    busy: boolean,
    actions: EditorActions,
): HTMLElement {
    const editor = node('section', 'setup-card host-editor');
    const title = profile.id ? hostText.editHost : hostText.addHost;
    const name = field(
        hostText.displayName, profile.name, value => { profile.name = value; },
        busy, { placeholder: hostExamples.displayName },
    );
    const connectionFields = profile.kind === 'wsl'
        ? wslFields(profile, distributions, busy, actions)
        : sshFields(profile, busy);

    const directory = field(
        hostText.projectDirectory, profile.projectPath ?? '',
        value => { profile.projectPath = value; }, busy, { placeholder: hostExamples.directory },
    );
    const controls = node('div', 'host-actions');
    controls.append(
        action(hostText.cancel, actions.cancel, busy),
        action(hostText.save, actions.save, busy, true),
    );

    editor.append(
        node('h2', '', title), connectionType(profile, busy, actions.changeKind),
        name, ...connectionFields, directory, controls,
    );
    return editor;
}

function hostLocation(host: Host): string {
    if (host.kind === 'local') return hostText.localLocation;
    if (host.kind === 'wsl') return host.distribution ?? '';

    const username = host.user ? host.user + '@' : '';
    return username + host.host + ':' + host.port;
}

function capabilityLabel(host: Host, result?: ProbeResult): string {
    if (host.canExecute) return hostText.executable;
    return result ? probeLabel(result) : hostText.saved;
}

interface RowActions {
    test(id: string): void;
    edit(host: Host): void;
    requestRemove(id: string): void;
    cancelRemove(): void;
    confirmRemove(id: string): void;
}

function hostControls(host: Host, busy: boolean, confirming: boolean, actions: RowActions): HTMLElement {
    const controls = node('div', 'host-actions');
    const test = action(hostText.testPath, () => actions.test(host.id), busy || !host.canTest);
    test.title = host.canTest ? hostText.testHelp : hostText.missingHelper;
    controls.append(test, action(hostText.edit, () => actions.edit(host), busy));

    if (!confirming) {
        controls.append(action(hostText.remove, () => actions.requestRemove(host.id), busy));
        return controls;
    }

    controls.append(
        action(hostText.cancel, actions.cancelRemove, busy),
        action(hostText.confirmRemove, () => actions.confirmRemove(host.id), busy),
    );
    return controls;
}

function hostRow(
    host: Host,
    result: ProbeResult | undefined,
    busy: boolean,
    confirming: boolean,
    actions: RowActions,
): HTMLElement {
    const row = node('article', 'host-row');
    const details = node('div', 'host-row-details');
    const heading = node('div', 'host-row-title');
    const name = host.kind === 'local' ? hostText.thisComputer : host.name;

    heading.append(node('strong', '', name), node('span', 'setup-badge', kindLabels[host.kind]));
    details.append(heading, node('small', 'setup-muted', hostLocation(host)));

    if (host.projectPath) {
        details.append(node('small', 'host-project-path', host.projectPath));
    }

    details.append(node('small', 'host-capability', capabilityLabel(host, result)));
    row.append(details);

    if (host.kind !== 'local') {
        row.append(hostControls(host, busy, confirming, actions));
    }

    return row;
}

interface ListActions extends RowActions {
    add(): void;
}

export function renderHostList(
    hosts: readonly Host[],
    results: ReadonlyMap<string, ProbeResult>,
    busy: boolean,
    removing: string,
    actions: ListActions,
): HTMLElement[] {
    const toolbar = node('div', 'host-toolbar');
    toolbar.append(node('h2', '', hostText.savedHosts), action(hostText.newHost, actions.add, busy, true));

    const list = node('section', 'host-list');

    for (const host of hosts) {
        list.append(hostRow(host, results.get(host.id), busy, removing === host.id, actions));
    }

    return busy ? [toolbar, list, node('p', 'setup-muted', hostText.working)] : [toolbar, list];
}
