import { t } from './i18n.js';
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
        return this.host(tab)?.name || t('Remote host', 'Máy từ xa');
    }

    render(view: RemoteView, tab: ChatTab, session: ChatSession | undefined, locked: boolean): void {
        view.hostRow.hidden = !tab.hostId && (!this.supported() || !!session || (!this.hosts.length && !this.error));
        if (view.hostRow.hidden) return;

        const active = this.host(tab);
        const result = this.probeFor(tab);
        const options = [['', t('Local', 'Máy này')], ...this.hosts.map(host => [host.id, host.name + ' · ' + host.kind.toUpperCase()])];
        if (tab.hostId && !active) options.push([tab.hostId, t('Unavailable remote host', 'Máy từ xa không khả dụng')]);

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
        view.hostProbe.textContent = result?.busy ? t('Checking…', 'Đang kiểm tra…') : t('Discover CLI', 'Tìm CLI');
        if (!tab.hostId) {
            view.hostNotice.textContent = this.error;
            return;
        }

        let notice = t('Choose a saved host and discover its CLI.', 'Chọn máy đã lưu và tìm CLI trên máy đó.');
        if (session?.remoteResumeBlocked || session?.status === 'interrupted') {
            notice = t('Remote completion was not confirmed. Start a new chat.', 'Chưa xác nhận máy từ xa hoàn tất. Tạo hội thoại mới.');
        } else if (!active) {
            notice = t('Saved host is missing. This chat will not switch to Local.', 'Không tìm thấy máy đã lưu. Hội thoại không tự chuyển về máy này.');
        } else if (!this.canProbe(active)) {
            notice = t('Remote helper or SSH username is missing.', 'Thiếu công cụ kết nối hoặc tên người dùng SSH.');
        } else if (result?.error) {
            notice = result.error;
        } else if (result?.busy) {
            notice = t('Checking CLI on the selected remote host…', 'Đang kiểm tra CLI trên máy từ xa đã chọn…');
        } else if (result) {
            notice = result.providers.some(provider => provider.installed && provider.enabled !== false)
                ? t('CLI detected; remote sign-in is not verified. Read-only, default model.', 'Đã phát hiện CLI; chưa xác minh đăng nhập. Chỉ đọc, model mặc định.')
                : t('No supported CLI detected on this remote host.', 'Không phát hiện CLI được hỗ trợ trên máy từ xa.');
        }

        view.hostNotice.textContent = [session?.workingDir || active?.projectPath, notice].filter(Boolean).join(' · ');
    }
}
