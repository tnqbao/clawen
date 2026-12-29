import { translate } from './i18n.js';
import type { ProviderSettings } from './provider-settings.js';
import type { AgentIdentity } from './runtime-client.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';

const COMPLETED_KEY = 'clawen.setup.completed.v1';

interface RuntimeReady {
    ready: boolean;
    hasSessions: boolean;
}

function mascot(id: string): HTMLPictureElement {
    const picture = node('picture', 'setup-mascot');
    const staticImage = node('source');
    staticImage.media = '(prefers-reduced-motion: reduce)';
    staticImage.srcset = `avatars/${id}.png`;

    const animated = node('img');
    animated.src = `onboarding/${id}-action.webp`;
    animated.alt = '';
    animated.decoding = 'async';
    animated.draggable = false;
    animated.addEventListener('error', () => { animated.src = `avatars/${id}.png`; }, { once: true });

    picture.append(staticImage, animated);
    return picture;
}

class Onboarding {
    private loading?: HTMLElement;
    private welcome?: HTMLDialogElement;
    private completed = false;

    constructor(
        private readonly settings: ProviderSettings,
        private readonly agents: readonly AgentIdentity[],
    ) {
        window.addEventListener('clawen:runtime-starting', () => this.showLoading());
        window.addEventListener('clawen:runtime-ready', event => {
            this.finish((event as CustomEvent<RuntimeReady>).detail);
        });
    }

    private hasCompleted(): boolean {
        if (this.completed) return true;

        try {
            return localStorage.getItem(COMPLETED_KEY) === 'true';
        } catch {
            return false;
        }
    }

    private markCompleted(): void {
        this.completed = true;

        try {
            localStorage.setItem(COMPLETED_KEY, 'true');
        } catch {
            // Completion still lasts for the current app invocation.
        }
    }

    private showLoading(): void {
        if (this.loading || !this.settings.connected) return;

        const loading = node('div', 'setup-loading');
        loading.setAttribute('role', 'status');
        loading.setAttribute('aria-live', 'polite');
        loading.append(mascot('black'), node('strong', '', translate('onboarding_loading_workspace')));
        document.body.append(loading);
        this.loading = loading;
    }

    private finish(detail: RuntimeReady | undefined): void {
        this.loading?.remove();
        this.loading = undefined;

        if (!detail?.ready || !this.settings.connected) return;

        if (detail.hasSessions) {
            this.markCompleted();
            return;
        }

        if (!this.hasCompleted()) this.showWelcome();
    }

    private showWelcome(): void {
        if (this.welcome?.open) return;

        const dialog = node('dialog', 'onboarding-dialog');
        dialog.id = 'onboardingDialog';
        dialog.setAttribute('aria-labelledby', 'onboardingTitle');

        const content = node('section', 'onboarding-content');
        const branding = node('div', 'onboarding-brand');
        const logo = node('img');
        logo.src = 'icon.png';
        logo.alt = '';
        logo.width = 32;
        logo.height = 32;
        branding.append(logo, node('span', '', 'Clawen'));

        const heading = node('h1', 'setup-heading', translate('onboarding_welcome_to_clawen'));
        heading.id = 'onboardingTitle';
        const intro = node('p', 'setup-subtitle', translate('onboarding_your_ai_team_in_a_workspace_of'));

        const team = node('div', 'onboarding-team');
        team.setAttribute('aria-label', translate('onboarding_agent_team'));

        for (const agent of this.agents) {
            const card = node('div', 'onboarding-mascot');
            card.append(
                mascot(agent.id),
                node('strong', '', agent.name),
                node('small', 'setup-muted', agent.role),
            );
            team.append(card);
        }

        const note = node('p', 'onboarding-note', translate('onboarding_clawen_uses_providers_and_sign_ins_already'));
        const footer = node('footer', 'onboarding-actions');
        const skip = button(translate('onboarding_skip'));
        skip.id = 'onboardingSkip';
        const configure = button(translate('onboarding_set_up_providers'), 'setup-primary');
        configure.id = 'onboardingConfigure';

        skip.addEventListener('click', () => dialog.close());
        configure.addEventListener('click', () => {
            this.markCompleted();
            dialog.close();
            this.settings.open('providers');
        });

        footer.append(skip, configure);
        content.append(branding, heading, intro, team, note, footer);
        dialog.append(content);

        dialog.addEventListener('close', () => {
            this.markCompleted();
            dialog.remove();
            this.welcome = undefined;
        }, { once: true });

        document.body.append(dialog);
        this.welcome = dialog;
        dialog.showModal();
    }
}

let onboarding: Onboarding | undefined;

export function installOnboarding(settings: ProviderSettings, agents: readonly AgentIdentity[]): void {
    onboarding ??= new Onboarding(settings, agents);
}
