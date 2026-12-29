import { runtimeBinding, errorText } from './runtime-client.js';
import { setupElement as node } from './setup-elements.js';
import { hostText } from './host-strings.js';
import {
    DEFAULT_SSH_PORT, probeLabel, renderHostEditor, renderHostList,
} from './host-settings-view.js';

export type RemoteHostKind = 'wsl' | 'ssh';
export type HostKind = 'local' | RemoteHostKind;

export interface HostProfile {
    id: string;
    kind: HostKind;
    name: string;
    distribution?: string;
    host?: string;
    user?: string;
    port?: number;
    projectPath?: string;
}

export interface Host extends HostProfile {
    canTest: boolean;
    canExecute: boolean;
}

interface Discovery {
    supported: boolean;
    available: boolean;
    distributions: string[];
    status: 'unsupported' | 'missing' | 'unavailable' | 'available';
}

export interface ProbeResult {
    reachable: boolean;
    canExecute: boolean;
    status: 'helper_missing' | 'timeout' | 'unreachable' | 'path_reachable';
}

interface HostBinding {
    ListWorkspaceHosts(): Promise<Host[]>;
    SaveWorkspaceHost(profile: HostProfile): Promise<Host>;
    DeleteWorkspaceHost(id: string): Promise<void>;
    DiscoverWorkspaceWSL(): Promise<Discovery>;
    TestWorkspaceHost(id: string): Promise<ProbeResult>;
}

const hostMethods = [
    'ListWorkspaceHosts', 'SaveWorkspaceHost', 'DeleteWorkspaceHost',
    'DiscoverWorkspaceWSL', 'TestWorkspaceHost',
] as const satisfies readonly (keyof HostBinding)[];

function hostBinding(): HostBinding | undefined {
    const native = runtimeBinding() as unknown as Partial<HostBinding> | undefined;
    if (!native) return;
    if (!hostMethods.every(method => typeof native[method] === 'function')) return;
    return native as HostBinding;
}

function newProfile(kind: RemoteHostKind, previous?: HostProfile): HostProfile {
    const common = {
        id: previous?.id ?? '',
        name: previous?.name ?? '',
        projectPath: previous?.projectPath ?? '',
        kind,
    };

    return kind === 'ssh'
        ? { ...common, port: DEFAULT_SSH_PORT }
        : { ...common, distribution: '' };
}

function editableProfile(host: Host): HostProfile {
    const { canTest: _canTest, canExecute: _canExecute, ...profile } = host;
    return profile;
}

function compareHosts(a: Host, b: Host): number {
    if (a.id === b.id) return 0;
    if (a.kind === 'local') return -1;
    if (b.kind === 'local') return 1;

    if (a.name < b.name) return -1;
    if (a.name > b.name) return 1;
    return a.id < b.id ? -1 : 1;
}

function discoveryNotice(result: Discovery): { text: string; error: boolean } {
    if (result.status === 'unsupported') return { text: hostText.unsupportedWSL, error: false };
    if (result.status !== 'available') return { text: hostText.unavailableWSL, error: true };

    return {
        text: result.distributions.length ? hostText.selectDistribution : hostText.noDistributions,
        error: false,
    };
}

class HostSettings {
    private readonly view = node('section', 'host-settings');
    private readonly notice = node('p', 'setup-notice');
    private readonly body = node('div', 'host-settings-body');

    private hosts: Host[] = [];
    private busy = false;
    private draft?: HostProfile;
    private removing = '';
    private distributions: string[] = [];
    private readonly results = new Map<string, ProbeResult>();

    constructor(private readonly native: HostBinding, container: HTMLElement) {
        this.notice.setAttribute('role', 'status');
        this.notice.setAttribute('aria-live', 'polite');
        this.notice.hidden = true;

        this.view.append(this.notice, this.body);
        container.append(this.view);
    }

    start(): void {
        void this.perform(() => this.refreshHosts());
    }

    private message(text: string, error = false): void {
        this.notice.hidden = !text;
        this.notice.textContent = text;
        this.notice.classList.toggle('setup-error', error);
    }

    private async perform(operation: () => Promise<void>): Promise<void> {
        if (this.busy || !this.view.isConnected) return;

        this.busy = true;
        this.message('');
        this.render();

        try {
            await operation();
        } catch (error) {
            this.message(errorText(error), true);
        } finally {
            this.busy = false;
            if (this.view.isConnected) this.render();
        }
    }

    private async refreshHosts(): Promise<void> {
        this.hosts = (await this.native.ListWorkspaceHosts() ?? []).sort(compareHosts);
    }

    private resetEditor(profile?: HostProfile): void {
        this.draft = profile;
        this.distributions = [];
        this.removing = '';
    }

    private openEditor(profile?: HostProfile): void {
        this.resetEditor(profile);
        this.render();
    }

    private async discoverDistributions(): Promise<void> {
        const result = await this.native.DiscoverWorkspaceWSL();
        this.distributions = result.distributions ?? [];
        const notice = discoveryNotice({ ...result, distributions: this.distributions });
        this.message(notice.text, notice.error);
    }

    private chooseDistribution(distribution: string): void {
        if (!this.draft || this.draft.kind !== 'wsl') return;

        this.draft.distribution = distribution;
        this.render();
    }

    private async saveProfile(profile: HostProfile): Promise<void> {
        const saved = await this.native.SaveWorkspaceHost(profile);
        this.results.delete(saved.id);
        this.hosts = [...this.hosts.filter(host => host.id !== saved.id), saved].sort(compareHosts);
        this.resetEditor();
        this.message(hostText.profileSaved);
        window.dispatchEvent(new CustomEvent('clawen:workspace-hosts-changed'));
    }

    private async testHost(id: string): Promise<void> {
        const result = await this.native.TestWorkspaceHost(id);
        this.results.set(id, result);
        this.message(probeLabel(result), !result.reachable);
    }

    private async removeHost(id: string): Promise<void> {
        await this.native.DeleteWorkspaceHost(id);
        this.results.delete(id);
        this.hosts = this.hosts.filter(host => host.id !== id);
        this.removing = '';
        this.message(hostText.profileRemoved);
        window.dispatchEvent(new CustomEvent('clawen:workspace-hosts-changed'));
    }

    private confirmRemoval(id: string): void {
        this.removing = id;
        this.render();
    }

    private renderEditor(profile: HostProfile): HTMLElement {
        return renderHostEditor(profile, this.distributions, this.busy, {
            changeKind: kind => this.openEditor(newProfile(kind, profile)),
            discover: () => void this.perform(() => this.discoverDistributions()),
            chooseDistribution: distribution => this.chooseDistribution(distribution),
            cancel: () => this.openEditor(),
            save: () => void this.perform(() => this.saveProfile(profile)),
        });
    }

    private render(): void {
        this.body.replaceChildren(node('p', 'setup-muted', hostText.description));

        if (this.draft) {
            this.body.append(this.renderEditor(this.draft));
            return;
        }

        this.body.append(...renderHostList(this.hosts, this.results, this.busy, this.removing, {
            add: () => this.openEditor(newProfile('wsl')),
            edit: host => this.openEditor(editableProfile(host)),
            test: id => void this.perform(() => this.testHost(id)),
            requestRemove: id => this.confirmRemoval(id),
            cancelRemove: () => this.confirmRemoval(''),
            confirmRemove: id => void this.perform(() => this.removeHost(id)),
        }));
    }
}

export function mountHostSettings(container: HTMLElement): void {
    const native = hostBinding();

    if (!native) {
        const view = node('section', 'host-settings');
        view.append(node('p', 'setup-muted', hostText.runtimeRequired));
        container.append(view);
        return;
    }

    new HostSettings(native, container).start();
}
