import { locale, t, type Locale } from './i18n.js';
import type { OfficeAgent } from './runtime-roster.js';
import type { SummonCommand } from './runtime-summon.js';
import { localizeActivityLabel } from './tool-display.js';
import { normalizeOfficeTeamState, officeCoordinationLabel, type OfficeTeamState } from './team-office-state.js';
import { officeStatusLabel, projectOfficeHeader, sameOfficeRoster } from './office-header.js';

export type OfficeTheme = 'light' | 'dark' | 'dracula';
export interface OfficeState {
    agents: OfficeAgent[];
    selected: string;
    summon: { id: string; token: number } | null;
    theme: OfficeTheme;
    locale: Locale;
    team?: OfficeTeamState | null;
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
    private rosterInitialized = false;
    private published: OfficeState | null = null;
    private publicationGeneration = 0;

    constructor(private readonly frame: HTMLIFrameElement, private readonly hooks: Hooks) {
        window.addEventListener('clawen:team-office-state', event => {
            this.team((event as CustomEvent<unknown>).detail);
        });
        window.addEventListener('message', event => {
            if (event.source === this.frame.contentWindow && event.data?.type === 'clawen-office-ready') {
                this.reconcileDocked();
            }
        });

        const native = window as NativeOffice;
        if (!this.binding || !native.runtime?.EventsOn) return;

        const title = t('Open Office in a separate window', 'Mở văn phòng trong cửa sổ riêng');
        const button = document.createElement('button');
        button.id = 'detachOffice';
        button.type = 'button';
        button.className = 'icon-btn';
        button.title = title;
        button.setAttribute('aria-label', title);
        button.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-5M12 3h5v5M17 3 9 11"/></svg>';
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
        if (this.rosterInitialized && sameOfficeRoster(this.state.agents, agents)) return;

        this.rosterInitialized = true;
        this.state = { ...this.state, agents: agents.map(agent => ({ ...agent })) };
        this.renderHeader();
        this.postDocked({ type: 'clawen-runtime-presence', agents: this.state.agents });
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
        const summon = command.type === 'clawen-agent-summon' ? { id, token } : null;
        const prior = this.state.summon;
        // A deliberate replay still reaches the docked renderer, but an
        // unchanged detached snapshot is not a new native window update.
        this.postDocked(command);
        if (prior?.id === summon?.id && prior?.token === summon?.token) return;

        this.state = { ...this.state, summon };
        this.publish();
    }

    async detach(): Promise<void> {
        if (!this.binding || this.phase !== 'docked') return;

        this.phase = 'opening';
        const generation = ++this.publicationGeneration;
        const initial = this.state;
        try {
            await this.binding.Open(initial);
            if (generation !== this.publicationGeneration) return;

            // Open must accept the bootstrap state before any Update can run.
            this.published = initial;
            this.publish();
        } catch {
            if (generation !== this.publicationGeneration) return;

            this.phase = 'docked';
            this.published = null;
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

    private team(value: unknown): void {
        const team = normalizeOfficeTeamState(value);
        if (!team || (this.state.team && team.sequence < this.state.team.sequence)) return;

        if (JSON.stringify(this.state.team) === JSON.stringify(team)) return;

        this.state = { ...this.state, team };
        this.renderHeader();
        this.sendTeam(false);
        this.publish();
    }

    private renderHeader(): void {
        const header = projectOfficeHeader(this.state.agents, this.state.team);
        const caption = document.querySelector<HTMLElement>('.office-caption');
        const captionText = this.state.agents.length + t(this.state.agents.length === 1 ? ' agent' : ' agents', ' agent');
        if (caption && caption.textContent !== captionText) caption.textContent = captionText;

        const status = document.getElementById('officeStatus');
        const label = officeStatusLabel(header, this.state.locale);
        if (status && status.textContent !== label) {
            status.textContent = label;
            status.title = label;
        }

        const activity = document.getElementById('activityText');
        const activities = [
            ...header.running.map(agent => agent.name + ' · ' + localizeActivityLabel(agent.activityLabel)),
            ...header.coordinating.map(({agent, progress}) => agent.name + ' · ' + officeCoordinationLabel(progress, this.state.locale)),
        ];
        const detail = activities.join(', ') || t('No tasks running', 'Không có tác vụ đang chạy');
        if (activity && activity.textContent !== detail) activity.textContent = detail;
    }

    private reconcileDocked(): void {
        if (this.rosterInitialized) this.postDocked({ type: 'clawen-runtime-presence', agents: this.state.agents });
        this.sendTeam(true);
    }

    private sendTeam(reconcile: boolean): void {
        if (this.state.team) this.postDocked({ type: 'clawen-team-state', team: this.state.team, reconcile });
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
        if (!this.binding || this.phase !== 'detached' || !this.published || this.published === this.state || this.publishing) return;

        void this.flush();
    }

    private async flush(): Promise<void> {
        if (!this.binding) return;

        this.publishing = true;
        try {
            while (this.phase === 'detached' && this.published && this.published !== this.state) {
                const next = this.state;
                const generation = this.publicationGeneration;
                try {
                    await this.binding.Update(next);
                } catch {
                    if (generation === this.publicationGeneration) {
                        this.published = null;
                        void this.dock();
                        return;
                    }

                    continue;
                }

                if (generation === this.publicationGeneration) this.published = next;
            }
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
            this.published = null;
            this.publicationGeneration++;
            delete document.documentElement.dataset.officeDetached;
            if (previous === 'detached') {
                this.postDocked({ type: 'clawen-shell-select', id: this.state.selected });
                this.reconcileDocked();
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
