import { translate } from './i18n.js';
import { errorText, type Provider, type RuntimeBinding } from './runtime-client.js';
import type { Host } from './host-settings.js';
import type { ChatTab } from './runtime-workspace.js';
import type { ChatSession } from './runtime-client.js';

interface RemoteView {
    hostRow: HTMLElement;
    hostSelect: HTMLSelectElement;
    hostProbe: HTMLButtonElement;
    hostNotice: HTMLElement;
}

interface Probe {
    host: Host;
    providers: Provider[];
    busy: boolean;
    error?: string;
}

export class RemoteChatHosts {
    private hosts: Host[] = [];
    private probes = new Map<string, Probe>();
    private generation = 0;
    private error = '';

    constructor(private readonly binding: RuntimeBinding, private readonly changed: () => void) {}

    supported(): boolean {
        return !!(this.binding.ListWorkspaceHosts && this.binding.DiscoverRemoteProviders && this.binding.CreateRemoteSession);
    }

    async refresh(): Promise<void> {
        if (!this.supported()) return;

        const generation = ++this.generation;
        this.probes.clear();
        this.error = '';
        try {
            const hosts = await this.binding.ListWorkspaceHosts!();
            if (generation !== this.generation) return;
            this.hosts = (hosts || []).filter(host => host.kind === 'ssh' || host.kind === 'wsl');
        } catch (error) {
            if (generation !== this.generation) return;
            this.hosts = [];
            this.error = errorText(error);
        } finally {
            if (generation === this.generation) this.changed();
        }
    }

    select(tab: ChatTab, hostId: string): boolean {
        if (tab.sessionID || (hostId && !this.hosts.some(host => host.id === hostId))) return false;
        this.probes.delete(tab.id);
        tab.hostId = hostId || undefined;
        tab.provider = '';
        tab.model = '';
        tab.effort = '';
        tab.workspaceId = undefined;
        tab.workingDir = '';
        return true;
    }

    private host(tab: ChatTab): Host | undefined {
        return this.hosts.find(host => host.id === tab.hostId);
    }

    private probeFor(tab: ChatTab): Probe | undefined {
        const result = this.probes.get(tab.id);
        return result?.host === this.host(tab) ? result : undefined;
    }

    providers(tab: ChatTab): Provider[] {
        const result = this.probeFor(tab);
        return result && !result.busy && !result.error ? result.providers : [];
    }

    private canProbe(host: Host | undefined): host is Host {
        return !!host?.canTest && (host.kind !== 'ssh' || !!host.user);
    }

    async probe(tab: ChatTab): Promise<void> {
        const host = this.host(tab);
        if (!this.canProbe(host) || !this.binding.DiscoverRemoteProviders || this.probeFor(tab)?.busy) return;

        const probe: Probe = { host, providers: [], busy: true };
        this.probes.set(tab.id, probe);
        this.changed();
        try {
            const providers = await this.binding.DiscoverRemoteProviders(host.id);
            if (this.probeFor(tab) !== probe) return;
            probe.providers = (providers || []).filter(provider => provider.id === 'codex' || provider.id === 'claude');
        } catch (error) {
            probe.error = errorText(error);
        } finally {
            probe.busy = false;
            this.changed();
        }
    }

    name(tab: ChatTab): string {
        return this.host(tab)?.name || translate('remote_chat_hosts_remote_host');
    }

    render(view: RemoteView, tab: ChatTab, session: ChatSession | undefined, locked: boolean): void {
        view.hostRow.hidden = !tab.hostId && (!this.supported() || !!session || (!this.hosts.length && !this.error));
        if (view.hostRow.hidden) return;

        const active = this.host(tab);
        const result = this.probeFor(tab);
        const options = [['', translate('remote_chat_hosts_local')], ...this.hosts.map(host => [host.id, host.name + ' · ' + host.kind.toUpperCase()])];
        if (tab.hostId && !active) options.push([tab.hostId, translate('remote_chat_hosts_unavailable_remote_host')]);

        const signature = JSON.stringify(options);
        if (view.hostSelect.dataset.options !== signature) {
            view.hostSelect.replaceChildren(...options.map(([id, title]) => {
                const option = document.createElement('option');
                option.value = id;
                option.textContent = title;
                return option;
            }));
            view.hostSelect.dataset.options = signature;
        }
        view.hostSelect.value = tab.hostId || '';
        view.hostSelect.disabled = !!session || locked || !this.supported();
        view.hostProbe.hidden = !tab.hostId;
        view.hostProbe.disabled = locked || !!result?.busy || !this.canProbe(active) || !!session?.remoteResumeBlocked;
        view.hostProbe.textContent = result?.busy ? translate('remote_chat_hosts_checking') : translate('remote_chat_hosts_discover_cli');
        if (!tab.hostId) {
            view.hostNotice.textContent = this.error;
            return;
        }

        let notice = translate('remote_chat_hosts_choose_a_saved_host_and_discover_its');
        if (session?.remoteResumeBlocked || session?.status === 'interrupted') {
            notice = translate('remote_chat_hosts_remote_completion_was_not_confirmed_start_a');
        } else if (!active) {
            notice = translate('remote_chat_hosts_saved_host_is_missing_this_chat_will');
        } else if (!this.canProbe(active)) {
            notice = translate('remote_chat_hosts_remote_helper_or_ssh_username_is_missing');
        } else if (result?.error) {
            notice = result.error;
        } else if (result?.busy) {
            notice = translate('remote_chat_hosts_checking_cli_on_the_selected_remote_host');
        } else if (result) {
            notice = result.providers.some(provider => provider.installed && provider.enabled !== false)
                ? translate('remote_chat_hosts_cli_detected_remote_sign_in_is_not')
                : translate('remote_chat_hosts_no_supported_cli_detected_on_this_remote');
        }

        view.hostNotice.textContent = [session?.workingDir || active?.projectPath, notice].filter(Boolean).join(' · ');
    }
}
