import { locale, t, type Locale } from './i18n.js';
import type { OfficeAgent } from './runtime-roster.js';
import type { SummonCommand } from './runtime-summon.js';

export type OfficeTheme = 'light' | 'dark' | 'dracula';
export interface OfficeState {
    agents: OfficeAgent[];
    selected: string;
    summon: { id: string; token: number } | null;
    theme: OfficeTheme;
    locale: Locale;
}

export interface OfficeEvent {
    type: 'ready' | 'closed' | 'select' | 'arrived';
    id?: string;
    token?: number;
}

interface OfficeBinding {
    Open(state: OfficeState): Promise<void>;
    Update(state: OfficeState): Promise<void>;
    Dock(): Promise<void>;
    Active(): Promise<boolean>;
}

interface NativeOffice extends Window {
    go?: { main?: { OfficeWindow?: OfficeBinding } };
    runtime?: { EventsOn(name: string, callback: (event: OfficeEvent) => void): () => void };
}

interface Hooks {
    change(detached: boolean): void;
    select(id: string): void;
    arrived(id: string, token: number): void;
    notice(message: string): void;
}

function theme(): OfficeTheme {
    const selected = document.documentElement.dataset.theme;
    if (selected === 'dracula') return 'dracula';
    return selected === 'dark' || document.body.classList.contains('dark') ? 'dark' : 'light';
}

export class OfficeWindowController {
    private readonly binding = (window as NativeOffice).go?.main?.OfficeWindow;
    private phase: 'docked' | 'opening' | 'detached' = 'docked';
    private state: OfficeState = { agents: [], selected: '', summon: null, theme: theme(), locale: locale() };
    private publishing = false;
    private dirty = false;

    constructor(private readonly frame: HTMLIFrameElement, private readonly hooks: Hooks) {
        const native = window as NativeOffice;
        if (!this.binding || !native.runtime?.EventsOn) return;

        const title = t('Open Office in a separate window', 'Mở văn phòng trong cửa sổ riêng');
        const button = document.createElement('button');
        button.id = 'detachOffice';
        button.type = 'button';
        button.className = 'icon-btn';
        button.title = title;
        button.setAttribute('aria-label', title);
        button.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="5.5" width="9" height="11" rx="1.5"/><rect x="8.5" y="2.5" width="9" height="11" rx="1.5" fill="var(--chat)"/><path d="M9 6h8"/></svg>';
        const label = document.createElement('span');
        label.className = 'office-window-action-label';
        label.textContent = t('New window', 'Cửa sổ riêng');
        button.append(label);
        document.getElementById('maximizeOffice')?.before(button);

        button.addEventListener('click', () => void this.detach());
        document.documentElement.dataset.officeDetachAvailable = 'true';
        document.addEventListener('clawen:detach-office', () => void this.detach());
        native.runtime.EventsOn('clawen:office-window-event', event => this.receive(event));

        const observer = new MutationObserver(() => this.setTheme());
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });

        // A UI reload must not orphan an open native Office presentation.
        void this.binding.Active().then(active => {
            if (active && this.phase === 'docked') return this.binding?.Dock();
        }).catch(() => undefined);
    }

    get detached(): boolean {
        return this.phase === 'detached';
    }

    get docked(): boolean {
        return !this.detached;
    }

    roster(agents: OfficeAgent[]): void {
        this.state = { ...this.state, agents };
        this.postDocked({ type: 'clawen-runtime-presence', agents });
        this.publish();
    }

    select(id: string, notifyDocked = true): void {
        if (this.state.selected === id) return;

        this.state = { ...this.state, selected: id };
        if (notifyDocked) this.postDocked({ type: 'clawen-shell-select', id });
        this.publish();
    }

    summon(command: SummonCommand): void {
        const { id, token } = command;
        this.state = { ...this.state, summon: command.type === 'clawen-agent-summon' ? { id, token } : null };
        this.postDocked(command);
        this.publish();
    }

    async detach(): Promise<void> {
        if (!this.binding || this.phase !== 'docked') return;

        this.phase = 'opening';
        try {
            await this.binding.Open(this.state);
            this.publish();
        } catch {
            this.phase = 'docked';
            this.hooks.notice(t('Could not open the office window.', 'Không thể mở cửa sổ văn phòng.'));
        }
    }

    async dock(): Promise<void> {
        if (!this.binding || this.phase === 'docked') return;

        try {
            await this.binding.Dock();
        } catch {
            this.hooks.notice(t('Could not dock the office window.', 'Không thể đưa văn phòng về ứng dụng.'));
        }
    }

    private postDocked(message: object): void {
        if (this.docked) this.frame.contentWindow?.postMessage(message, '*');
    }

    private setTheme(): void {
        const current = theme();
        if (this.state.theme === current) return;

        this.state = { ...this.state, theme: current };
        this.publish();
    }

    private publish(): void {
        if (!this.binding || this.phase === 'docked') return;

        this.dirty = true;
        if (!this.publishing) void this.flush();
    }

    private async flush(): Promise<void> {
        if (!this.binding) return;

        this.publishing = true;
        try {
            while (this.dirty && this.phase !== 'docked') {
                this.dirty = false;
                await this.binding.Update(this.state);
            }
        } catch {
            void this.dock();
        } finally {
            this.publishing = false;
        }
    }

    private receive(event: OfficeEvent): void {
        if (event.type === 'ready' && this.phase === 'opening') {
            if (this.state.summon) {
                this.postDocked({ type: 'clawen-agent-release', ...this.state.summon });
            }

            this.phase = 'detached';
            document.documentElement.dataset.officeDetached = 'true';
            this.hooks.change(true);
            this.publish();
            return;
        }

        if (event.type === 'closed') {
            const previous = this.phase;
            this.phase = 'docked';
            delete document.documentElement.dataset.officeDetached;
            if (previous === 'detached') {
                this.postDocked({ type: 'clawen-shell-select', id: this.state.selected });
                this.hooks.change(false);
            } else if (previous === 'opening') {
                this.hooks.notice(t('The office window did not start. Office is still docked.', 'Cửa sổ văn phòng chưa khởi động. Văn phòng vẫn nằm trong ứng dụng.'));
            }
            return;
        }

        if (this.phase !== 'detached' || !event.id) return;

        if (event.type === 'select') this.hooks.select(event.id);
        if (event.type === 'arrived' && Number.isSafeInteger(event.token)) this.hooks.arrived(event.id, event.token!);
    }
}
