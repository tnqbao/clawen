import type { AgentID } from './runtime-client.js';

export type SummonCommand = {
    type: 'clawen-agent-summon' | 'clawen-agent-release';
    id: AgentID;
    token: number;
};

type DeskState = 'inactive' | 'away' | 'returning' | 'ready';

interface Summon {
    id: AgentID;
    token: number;
    ready: boolean;
    touchedAt: number;
}

const IDLE_AT_DESK_MS = 30000;

export class DeskReadiness {
    private target = '';
    private current?: Summon;
    private sequence = 0;

    constructor(
        private readonly post: (command: SummonCommand) => void,
        private readonly changed: () => void,
        private readonly now = Date.now,
    ) {}

    focus(id: AgentID): void {
        if (this.target === id) return;

        this.release();
        this.target = id;
        if (id) this.request(id);
        else this.changed();
    }

    touch(id: AgentID): void {
        if (!id) return;
        if (this.target !== id) this.focus(id);
        else if (!this.current) this.request(id);

        if (this.current?.id === id) this.current.touchedAt = this.now();
    }

    state(id: AgentID): DeskState {
        if (!id || id !== this.target) return 'inactive';
        if (!this.current) return 'away';

        return this.current.ready ? 'ready' : 'returning';
    }

    ready(id: AgentID, token: number): void {
        if (this.current?.id !== id || this.current.token !== token || this.current.ready) return;

        this.current.ready = true;
        this.current.touchedAt = this.now();
        this.changed();
    }

    replay(): void {
        if (!this.current) return;

        this.current.ready = false;
        this.post({ type: 'clawen-agent-summon', id: this.current.id, token: this.current.token });
        this.changed();
    }

    releaseIdle(eligible: boolean): void {
        if (!eligible || !this.current?.ready || this.now() - this.current.touchedAt < IDLE_AT_DESK_MS) return;

        this.release();
        this.changed();
    }

    private request(id: AgentID): void {
        this.current = { id, token: ++this.sequence, ready: false, touchedAt: this.now() };
        this.post({ type: 'clawen-agent-summon', id, token: this.current.token });
        this.changed();
    }

    private release(): void {
        if (!this.current) return;

        this.post({ type: 'clawen-agent-release', id: this.current.id, token: this.current.token });
        this.current = undefined;
    }
}
