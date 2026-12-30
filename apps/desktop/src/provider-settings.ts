import { APP_VERSION } from './version.js';
import { locale, translate, type Locale } from './i18n.js';
import { activeTheme, setTheme, themeLabel, THEMES } from './theme.js';
import { mountLayoutSettings, type LayoutSettingsController } from './layout-settings.js';
import { mountRosterSettings } from './roster-dialog.js';
import { mountHostSettings } from './host-settings.js';
import { SHORTCUTS, shortcutLabel, shortcutsFor, type ShortcutScope } from './shortcuts.js';
import { providerMark } from './provider-mark.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import { runtimeBinding, errorText, type ProviderConfiguration, type ProviderSetting, type RuntimeBinding } from './runtime-client.js';

type ProviderSettingsBinding = Required<Pick<RuntimeBinding,
    'ListProviderSettings' | 'ConfigureProvider' | 'PickProviderExecutable'>>;

type SettingsSection = 'general' | 'appearance' | 'shortcuts' | 'agents' | 'providers' | 'projects' | 'hosts' | 'about';

const SECTIONS: Record<SettingsSection, { title: string; description: string; icon: string; group: string }> = {
    general: { title: translate('provider_settings_general'), description: translate('provider_settings_general_workspace_preferences'), icon: 'M3 9l7-6 7 6v8H3zM8 17v-5h4v5', group: translate('provider_settings_application') },
    appearance: { title: translate('provider_settings_appearance'), description: translate('provider_settings_workspace_theme_and_layout'), icon: 'M10 3a7 7 0 1 0 7 7h-7zM13 3v4h4', group: translate('provider_settings_application') },
    shortcuts: {
        title: translate('provider_settings_keyboard_shortcuts'),
        description: translate('provider_settings_built_in_shortcuts_for_chat_and_the'),
        icon: 'M2.5 5.5h15v9h-15zM5 8h1m2 0h1m2 0h1m2 0h1M5 11h1m2 0h4m2 0h1',
        group: translate('provider_settings_application'),
    },
    agents: { title: 'AI agents', description: translate('provider_settings_create_agents_and_configure_their_roles_skills'), icon: 'M4 6h12v11H4zM8 10h.1m4 0h.1M7 14h6M10 3v3', group: 'Agents' },
    providers: { title: 'Providers', description: translate('provider_settings_manage_agent_cl_is_and_local_authentication'), icon: 'M7 3v5m6-5v5M5 8h10v3a5 5 0 0 1-10 0zm5 8v3', group: 'Agents' },
    projects: { title: translate('provider_settings_projects_workspaces'), description: translate('provider_settings_manage_project_teams_and_local_working_directories'), icon: 'M3 6h5l2 2h7v9H3z', group: 'Workspace' },
    hosts: { title: translate('provider_settings_workspace_hosts'), description: translate('provider_settings_manage_local_wsl_and_ssh_host_profiles'), icon: 'M3 4h14v5H3zM3 11h14v5H3zM6 6.5h.1M6 13.5h.1', group: 'Workspace' },
    about: { title: translate('provider_settings_about'), description: translate('provider_settings_about_clawen_and_local_first_data'), icon: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm0 6v5m0-7h.01', group: translate('provider_settings_information') },
};

function settingsIcon(path: string): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('d', path);
    svg.append(line);
    return svg;
}

function isSection(section: string | undefined): section is SettingsSection {
    return !!section && Object.hasOwn(SECTIONS, section);
}
type Operation = 'refresh' | 'pick' | 'save' | 'auth';

const OPEN_SETTINGS = 'clawen:open-settings';
const PROVIDERS_CHANGED = 'clawen:providers-changed';

function binding(): ProviderSettingsBinding | undefined {
    const runtime = runtimeBinding();
    if (!runtime ||
        typeof runtime.ListProviderSettings !== 'function' ||
        typeof runtime.ConfigureProvider !== 'function' ||
        typeof runtime.PickProviderExecutable !== 'function') return undefined;

    return runtime as ProviderSettingsBinding;
}

function stateLabel(provider: ProviderSetting): string {
    if (!provider.enabled) return provider.installed ? translate('provider_settings_disabled_cli_available') : translate('provider_settings_disabled_cli_missing');

    return provider.installed ? translate('provider_settings_cli_detected') : translate('provider_settings_cli_not_found');
}

function statusBadge(provider: ProviderSetting): HTMLElement {
    const badge = node('span', 'setup-badge', stateLabel(provider));
    badge.dataset.state = !provider.enabled ? 'disabled' : provider.installed ? 'ready' : 'missing';
    return badge;
}

function authenticationLabel(provider: ProviderSetting): string {
    if (!provider.enabled || !provider.installed) return translate('provider_settings_sign_in_not_checked');

    switch (provider.authStatus) {
        case 'authenticated': return translate('provider_settings_cli_reports_signed_in');
        case 'unauthenticated': return translate('provider_settings_cli_reports_signed_out');
        default: return translate('provider_settings_sign_in_not_checked');
    }
}

function publishProvidersChanged(): void {
    window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED));
}

function draftFrom(provider: ProviderSetting, enable = provider.enabled): ProviderConfiguration {
    return {
        id: provider.id,
        enabled: enable,
        executablePath: provider.source === 'custom' ? provider.executablePath : '',
    };
}

export class ProviderSettings {
    private readonly page = node('section', 'provider-settings');
    private readonly crumb = node('strong', 'settings-current');
    private readonly search = node('input', 'settings-search-input');
    private readonly groups = new Map<string, HTMLElement>();
    private readonly title = node('h1', 'setup-heading', 'Providers');
    private readonly subtitle = node('p', 'setup-subtitle');
    private readonly body = node('div', 'provider-settings-body');
    private readonly notice = node('p', 'setup-notice');
    private readonly nav = new Map<SettingsSection, HTMLButtonElement>();
    private section: SettingsSection = 'general';
    private providers: ProviderSetting[] = [];
    private draft?: ProviderConfiguration;
    private operation?: Operation;
    private selectedAgent?: string;
    private selectedProject?: string;
    private selectedProjectFolder?: string;
    private revision = 0;
    private opener?: HTMLElement;
    private message = '';
    private error = false;

    constructor(private readonly layoutSettings?: LayoutSettingsController) {
        this.page.id = 'providerSettingsPage';
        this.page.hidden = true;
        this.page.setAttribute('aria-labelledby', 'providerSettingsTitle');
        this.title.id = 'providerSettingsTitle';
        this.notice.setAttribute('role', 'status');
        this.notice.setAttribute('aria-live', 'polite');

        const rail = node('aside', 'provider-settings-rail');
        const back = button('', 'settings-back');
        back.id = 'settingsBack';
        back.append(settingsIcon('M13 4l-6 6 6 6M7 10h10'), node('span', '', translate('provider_settings_back_to_app')));
        back.addEventListener('click', () => this.close());

        const searchBox = node('label', 'settings-search');
        this.search.type = 'search';
        this.search.placeholder = translate('provider_settings_search_settings');
        this.search.setAttribute('aria-label', translate('provider_settings_search_settings'));
        this.search.addEventListener('input', () => this.filterNavigation());
        searchBox.append(settingsIcon('M8.5 3a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zm4 10 4.5 4.5'), this.search);

        const navigation = node('nav', 'provider-settings-nav');
        navigation.setAttribute('aria-label', translate('provider_settings_settings_sections'));
        for (const [key, item] of Object.entries(SECTIONS)) {
            const section = key as SettingsSection;
            let group = this.groups.get(item.group);
            if (!group) {
                group = node('section', 'settings-nav-group');
                group.append(node('span', 'settings-nav-label', item.group));
                navigation.append(group);
                this.groups.set(item.group, group);
            }

            const entry = button('', 'provider-settings-nav-item');
            entry.dataset.section = section;
            entry.append(settingsIcon(item.icon), node('span', '', item.title));
            entry.addEventListener('click', () => this.selectSection(section));
            this.nav.set(section, entry);
            group.append(entry);
        }

        const footer = node('div', 'provider-settings-local');
        const logo = node('img');
        logo.src = 'logo-mark.png';
        logo.alt = '';
        footer.append(logo, node('span', '', `Clawen · v${APP_VERSION}`));
        rail.append(back, searchBox, navigation, footer);

        const main = node('section', 'provider-settings-main');
        const topbar = node('header', 'provider-settings-topbar');
        const breadcrumb = node('div', 'settings-breadcrumb');
        breadcrumb.append(node('span', '', translate('provider_settings_settings')), settingsIcon('m8 5 5 5-5 5'), this.crumb);
        topbar.append(breadcrumb);

        const scroll = node('div', 'settings-scroll');
        const content = node('div', 'settings-content');
        const header = node('header', 'provider-settings-header');
        header.append(this.title, this.subtitle);
        content.append(header, this.notice, this.body);
        scroll.append(content);
        main.append(topbar, scroll);
        this.page.append(rail, main);
        (document.getElementById('workspace') || document.body).append(this.page);

        window.addEventListener(OPEN_SETTINGS, event => {
            const detail = (event as CustomEvent<{ section?: string; agentId?: string; projectId?: string; projectFolder?: string }>).detail;
            const requested = detail?.section;
            this.open(isSection(requested) ? requested : 'general', detail?.agentId, detail?.projectId, detail?.projectFolder);
        });
        window.addEventListener('clawen:close-settings', () => this.close());
        window.addEventListener('clawen:language-change-blocked', event => {
            if (this.page.hidden) return;

            this.setNotice((event as CustomEvent<string>).detail, true);
            this.render();
        });
        document.getElementById('railTerminal')?.addEventListener('click', () => this.close(), true);
        document.addEventListener('keydown', event => {
            if (this.page.hidden || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;

            event.preventDefault();
            this.close();
        });
    }

    get connected(): boolean { return !!binding(); }

    open(section: SettingsSection = 'general', agentId?: string, projectId?: string, projectFolder?: string): void {
        if (this.page.hidden) {
            this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
            this.page.hidden = false;
            document.body.classList.add('settings-active');
            this.search.value = '';
            this.filterNavigation();
            document.getElementById('settingsBottom')?.setAttribute('aria-pressed', 'true');
            window.dispatchEvent(new CustomEvent('clawen:settings-visibility'));
        }

        this.selectSection(section, agentId, projectId, projectFolder);
        this.nav.get(section)?.focus();
    }

    private close(): void {
        if (this.page.hidden) return;

        this.revision++;
        this.operation = undefined;
        this.draft = undefined;
        this.page.hidden = true;
        this.body.replaceChildren();
        document.body.classList.remove('settings-active');
        document.getElementById('settingsBottom')?.setAttribute('aria-pressed', 'false');
        window.dispatchEvent(new CustomEvent('clawen:settings-visibility'));
        this.opener?.focus();
        this.opener = undefined;
    }

    private filterNavigation(): void {
        const query = this.search.value.trim().toLocaleLowerCase();
        for (const [section, item] of this.nav) {
            const entry = SECTIONS[section];
            item.hidden = ![entry.title, entry.group, entry.description].join(' ').toLocaleLowerCase().includes(query);
        }
        for (const group of this.groups.values()) group.hidden = !group.querySelector('button:not([hidden])');
    }

    private selectSection(section: SettingsSection, agentId?: string, projectId?: string, projectFolder?: string): void {
        if (this.operation) return;

        this.section = section;
        this.selectedAgent = section === 'agents' || section === 'projects' ? agentId : undefined;
        this.selectedProject = section === 'projects' ? projectId : undefined;
        this.selectedProjectFolder = section === 'projects' ? projectFolder : undefined;
        this.draft = undefined;
        this.setNotice('');
        this.page.querySelector('.settings-scroll')?.scrollTo(0, 0);

        if (section === 'providers') {
            void this.refresh();
            return;
        }

        this.render();
    }

    private setNotice(message: string, error = false): void {
        this.message = message;
        this.error = error;
    }

    async refresh(): Promise<void> {
        const native = binding();
        if (this.operation) return;

        if (!native) {
            this.providers = [];
            this.setNotice(translate('provider_settings_desktop_runtime_is_unavailable_open_clawen_to'));
            this.render();
            return;
        }

        const revision = ++this.revision;
        this.operation = 'refresh';
        this.setNotice(translate('provider_settings_checking_local_providers'));
        this.render();

        try {
            const providers = await native.ListProviderSettings();
            if (revision !== this.revision) return;

            this.providers = providers ?? [];
            this.setNotice('');
            publishProvidersChanged();
        } catch (error) {
            if (revision !== this.revision) return;

            this.setNotice(errorText(error), true);
        } finally {
            if (revision === this.revision) {
                this.operation = undefined;
                this.render();
            }
        }
    }

    private render(): void {
        const section = SECTIONS[this.section];
        this.title.textContent = section.title;
        this.crumb.textContent = section.title;
        this.subtitle.textContent = section.description;

        for (const [key, item] of this.nav) {
            item.setAttribute('aria-current', key === this.section ? 'page' : 'false');
            item.disabled = !!this.operation;
        }

        this.notice.textContent = this.message;
        this.notice.classList.toggle('setup-error', this.error);
        this.notice.hidden = !this.message;
        this.body.replaceChildren();

        switch (this.section) {
            case 'general': this.renderGeneral(); return;
            case 'appearance': this.renderAppearance(); return;
            case 'shortcuts': this.renderShortcuts(); return;
            case 'agents':
                mountRosterSettings(this.body, 'agents', () => this.close(), this.selectedAgent);
                this.selectedAgent = undefined;
                return;
            case 'projects':
                mountRosterSettings(this.body, 'projects', () => this.close(), this.selectedAgent, this.selectedProject, this.selectedProjectFolder);
                this.selectedAgent = undefined;
                this.selectedProject = undefined;
                this.selectedProjectFolder = undefined;
                return;
            case 'hosts': mountHostSettings(this.body); return;
            case 'about': this.renderAbout(); return;
        }

        const provider = this.providers.find(item => item.id === this.draft?.id);
        if (provider && this.draft) {
            this.renderEditor(provider, this.draft);
            return;
        }

        this.renderList();
    }

    private settingGroup(label: string, ...rows: HTMLElement[]): void {
        const group = node('section', 'settings-group');
        group.append(node('h2', 'settings-group-title', label));
        const list = node('div', 'settings-row-list');
        list.append(...rows);
        group.append(list);
        this.body.append(group);
    }

    private row(title: string, description: string, control: HTMLElement): HTMLElement {
        const row = node('div', 'settings-row');
        const text = node('div', 'settings-row-copy');
        text.append(node('strong', '', title), node('small', '', description));
        row.append(text, control);
        return row;
    }

    private renderGeneral(): void {
        const providers = button(translate('provider_settings_manage'));
        providers.addEventListener('click', () => this.selectSection('providers'));
        const workspace = button(translate('provider_settings_manage'));
        workspace.addEventListener('click', () => this.selectSection('projects'));

        const language = node('select', 'settings-language');
        language.setAttribute('aria-label', translate('provider_settings_language'));
        for (const [value, label] of [['en', 'English'], ['vi', 'Tiếng Việt']] as const) {
            const option = node('option', '', label);
            option.value = value;
            language.append(option);
        }
        language.value = locale();
        language.addEventListener('change', () => window.dispatchEvent(
            new CustomEvent<Locale>('clawen:request-language', { detail: language.value as Locale })
        ));

        this.settingGroup(translate('provider_settings_application'),
            this.row('Clawen', 'Local AI agent workspace', node('span', 'setup-muted', `v${APP_VERSION}`)),
            this.row(translate('provider_settings_language'), translate('provider_settings_choose_the_app_interface_language'), language));
        this.settingGroup(translate('provider_settings_workspace'),
            this.row('AI Providers', translate('provider_settings_connect_to_agent_cl_is_installed_on_this'), providers),
            this.row(translate('provider_settings_projects_and_workspaces'), translate('provider_settings_register_and_manage_working_directories'), workspace));
        this.settingGroup(translate('provider_settings_chat'),
            this.row(SHORTCUTS.sendMessage.label, SHORTCUTS.sendMessage.description, node('kbd', '', shortcutLabel('sendMessage'))),
            this.row(translate('provider_settings_sessions'), translate('provider_settings_chats_and_preferences_are_stored_locally'), node('span', 'setup-muted', 'Local-first')));
    }

    private renderShortcuts(): void {
        const groups: Record<ShortcutScope, string> = {
            chat: translate('provider_settings_chat_tabs'),
            composer: translate('provider_settings_composer'),
            workspace: translate('provider_settings_workspace'),
        };

        for (const scope of Object.keys(groups) as ShortcutScope[]) {
            const rows = shortcutsFor(scope).map(id => {
                const binding = SHORTCUTS[id];
                return this.row(binding.label, binding.description, node('kbd', 'shortcut-key', shortcutLabel(id)));
            });
            this.settingGroup(groups[scope], ...rows);
        }

        this.body.append(node('p', 'setup-muted', translate('provider_settings_workspace_shortcuts_do_not_run_inside_dialogs')));
    }

    private renderAppearance(): void {
        const themes = node('div', 'settings-themes');
        themes.setAttribute('role', 'group');
        themes.setAttribute('aria-label', translate('provider_settings_color_theme'));
        const choices = THEMES.map(mode => {
            const choice = button(themeLabel(mode), 'settings-theme');
            choice.dataset.mode = mode;
            const preview = node('span', 'settings-theme-preview');
            preview.dataset.theme = mode;
            preview.setAttribute('aria-hidden', 'true');
            choice.prepend(preview);
            choice.addEventListener('click', () => {
                setTheme(mode);
                updateSelection();
            });
            themes.append(choice);
            return choice;
        });
        const updateSelection = () => {
            for (const choice of choices) {
                choice.setAttribute('aria-pressed', String(choice.dataset.mode === activeTheme()));
            }
        };
        updateSelection();

        this.settingGroup(translate('provider_settings_theme'),
            this.row(translate('provider_settings_color_theme'),
                translate('provider_settings_applies_to_the_interface_chat_code_and'), themes));
        if (this.layoutSettings) mountLayoutSettings(this.body, this.layoutSettings);
    }

    private renderAbout(): void {
        const info = node('article', 'setup-card provider-about');
        info.append(
            node('h2', '', 'Clawen'),
            node('p', '', translate('provider_settings_chat_with_installed_agent_cl_is_select_a')),
            node('h3', '', translate('provider_settings_local_data')),
            node('p', '', translate('provider_settings_chat_history_and_provider_settings_are_stored')),
            node('h3', '', translate('provider_settings_permissions_and_authentication')),
            node('p', '', translate('provider_settings_providers_use_existing_cli_authentication_clawen_does')),
        );
        this.body.append(info);
    }

    private renderList(): void {
        const available = this.providers.filter(item => item.enabled && item.installed).length;
        const toolbar = node('div', 'provider-list-toolbar');
        const count = node('span', 'setup-muted', this.connected
            ? translate('provider_settings_available_cli_detected_providers_count_supported', { available, providersCount: this.providers.length })
            : translate('provider_settings_runtime_unavailable'));
        const actions = node('div', 'provider-toolbar-actions');
        const refresh = button(translate('provider_settings_refresh'));
        refresh.disabled = !!this.operation || !this.connected;
        refresh.addEventListener('click', () => void this.refresh());

        const catalog = node('details', 'provider-catalog');
        const summary = node('summary', 'setup-primary', translate('provider_settings_add_provider'));
        summary.setAttribute('aria-label', translate('provider_settings_add_provider_alternative'));
        catalog.append(summary);

        if (!this.connected || !this.providers.length || this.operation) {
            catalog.classList.add('setup-disabled');
            summary.setAttribute('aria-disabled', 'true');
            summary.addEventListener('click', event => event.preventDefault());
        } else {
            const options = node('div', 'provider-catalog-options');

            for (const provider of this.providers) {
                const option = button(provider.name, 'provider-catalog-option');
                option.append(node('small', 'setup-muted', provider.enabled ? translate('provider_settings_enabled_configure') : translate('provider_settings_add_provider_alternative')));
                option.addEventListener('click', () => this.edit(provider, true));
                options.append(option);
            }

            catalog.append(options);
        }

        actions.append(refresh, catalog);
        toolbar.append(count, actions);
        this.body.append(toolbar);

        if (!this.connected || !this.providers.length) {
            const empty = node('div', 'setup-card provider-empty');
            empty.append(
                node('strong', '', this.connected ? translate('provider_settings_no_providers_to_display') : translate('provider_settings_desktop_not_connected')),
                node('p', '', this.connected
                    ? translate('provider_settings_refresh_to_check_supported_cl_is')
                    : translate('provider_settings_providers_can_only_be_configured_in_the')),
            );
            this.body.append(empty);
            return;
        }

        const list = node('div', 'provider-card-list');

        for (const provider of this.providers) list.append(this.providerCard(provider));

        this.body.append(
            list,
            node('p', 'provider-local-explanation', translate('provider_settings_clawen_uses_existing_cl_is_and_authentication_detecting')),
        );
    }

    private providerCard(provider: ProviderSetting): HTMLElement {
        const card = node('article', 'setup-card provider-card');
        card.dataset.provider = provider.id;
        const mark = providerMark(provider.id);
        const info = node('div', 'provider-card-info');
        const heading = node('div', 'provider-card-heading');
        heading.append(node('h2', '', provider.name), statusBadge(provider));

        const path = node('span', 'provider-card-path', provider.executablePath || translate('provider_settings_executable_not_found'));
        path.title = provider.executablePath;
        const sourceLabel = {
            custom: translate('provider_settings_custom_path'),
            path: translate('provider_settings_automatically_via_path'),
            'desktop-app': translate('provider_settings_bundled_with_desktop_app'),
        }[provider.source];
        const source = node('small', 'setup-muted', sourceLabel);
        const auth = node('small', 'provider-auth-label', authenticationLabel(provider));
        auth.dataset.auth = provider.authStatus || 'not_checked';
        info.append(heading, path, source, auth);

        const controls = node('div', 'provider-card-actions');
        const check = button(translate('provider_settings_check_sign_in'));
        check.dataset.authProvider = provider.id;
        check.disabled = !!this.operation || !provider.enabled || !provider.installed || !runtimeBinding()?.CheckProviderAuthentication;
        check.addEventListener('click', () => void this.checkAuthentication(provider.id));
        const configure = button(provider.enabled ? translate('provider_settings_configure') : translate('provider_settings_add_provider_alternative'));
        configure.disabled = !!this.operation;
        configure.addEventListener('click', () => this.edit(provider, true));
        controls.append(check, configure);
        card.append(mark, info, controls);
        return card;
    }

    private edit(provider: ProviderSetting, enable: boolean): void {
        if (this.operation) return;

        this.draft = draftFrom(provider, enable);
        this.setNotice('');
        this.render();
    }

    private cancelEdit(): void {
        if (this.operation) return;

        this.draft = undefined;
        this.setNotice('');
        this.render();
    }

    private renderEditor(provider: ProviderSetting, draft: ProviderConfiguration): void {
        const back = button(translate('provider_settings_all_providers'), 'setup-back');
        back.disabled = !!this.operation;
        back.addEventListener('click', () => this.cancelEdit());
        this.body.append(back);

        const editor = node('section', 'setup-card provider-editor');
        editor.dataset.provider = provider.id;
        const heading = node('div', 'provider-card-heading');
        heading.append(providerMark(provider.id), node('h2', '', provider.name), statusBadge(provider));

        const enableRow = node('label', 'provider-enable-row');
        const enableText = node('div');
        enableText.append(
            node('strong', '', translate('provider_settings_enable_provider')),
            node('small', 'setup-muted', translate('provider_settings_allow_new_chats_and_requests_through_this')),
        );
        const enabled = node('input');
        enabled.id = 'providerEnabled';
        enabled.type = 'checkbox';
        enabled.checked = draft.enabled;
        enabled.disabled = !!this.operation;
        enableRow.append(enableText, enabled);

        const pathSection = node('div', 'provider-path-section');
        const pathHeading = node('h3', '', 'Executable');
        const path = node('output', 'provider-path-value', draft.executablePath || translate('provider_settings_auto_detect'));
        path.id = 'providerExecutablePath';
        path.setAttribute('aria-label', translate('provider_settings_executable_path'));
        path.title = draft.executablePath;
        pathSection.append(pathHeading, path);

        if (!draft.executablePath && provider.source !== 'custom' && provider.executablePath) {
            pathSection.append(node('small', 'setup-muted', translate('provider_settings_detected_path_executable_path', { executablePath: provider.executablePath })));
        }

        const pathActions = node('div', 'provider-path-actions');
        const choose = button(translate('provider_settings_choose_executable'));
        choose.id = 'providerPickExecutable';
        choose.disabled = !!this.operation;
        choose.addEventListener('click', () => void this.pickExecutable(draft));

        const reset = button(translate('provider_settings_auto_detect'));
        reset.id = 'providerResetPath';
        reset.disabled = !!this.operation || !draft.executablePath;
        reset.addEventListener('click', () => {
            draft.executablePath = '';
            this.setNotice('');
            this.render();
        });

        pathActions.append(choose, reset);
        pathSection.append(pathActions, node('small', 'setup-muted', translate('provider_settings_select_the_executable_of_an_installed_cli')));

        const footer = node('div', 'provider-editor-footer');
        const cancel = button(translate('provider_settings_cancel'));
        cancel.disabled = !!this.operation;
        cancel.addEventListener('click', () => this.cancelEdit());
        const save = button(translate('provider_settings_save_changes'), 'setup-primary');
        save.id = 'providerSave';
        const initial = draftFrom(provider);
        const updateSave = () => {
            save.disabled = !!this.operation || (
                initial.enabled === draft.enabled && initial.executablePath === draft.executablePath
            );
        };
        updateSave();

        enabled.addEventListener('change', () => {
            draft.enabled = enabled.checked;
            updateSave();
        });
        save.addEventListener('click', () => void this.save(draft));
        footer.append(cancel, save);

        editor.append(heading, enableRow, pathSection, footer);
        this.body.append(editor, node('p', 'provider-local-explanation', translate('provider_settings_clawen_will_not_install_acli_sign')));
    }

    private async checkAuthentication(id: string): Promise<void> {
        const native = runtimeBinding();
        if (!native?.CheckProviderAuthentication || this.operation) return;

        const revision = ++this.revision;
        this.operation = 'auth';
        this.setNotice(translate('provider_settings_checking_cli_sign_in_status'));
        this.render();

        try {
            const provider = await native.CheckProviderAuthentication(id);
            if (revision !== this.revision) return;

            this.providers = this.providers.map(item => item.id === id ? provider : item);
            this.setNotice(authenticationLabel(provider));
            publishProvidersChanged();
        } catch (error) {
            if (revision !== this.revision) return;

            this.setNotice(errorText(error), true);
        } finally {
            if (revision === this.revision) {
                this.operation = undefined;
                this.render();
            }
        }
    }

    private async pickExecutable(draft: ProviderConfiguration): Promise<void> {
        const native = binding();
        if (!native || this.operation) return;

        const revision = ++this.revision;
        this.operation = 'pick';
        this.setNotice(translate('provider_settings_choosing_executable'));
        this.render();

        try {
            const selected = await native.PickProviderExecutable(draft.id);
            if (revision !== this.revision) return;

            if (selected) draft.executablePath = selected;

            this.setNotice('');
        } catch (error) {
            if (revision !== this.revision) return;

            this.setNotice(errorText(error), true);
        } finally {
            if (revision === this.revision) {
                this.operation = undefined;
                this.render();
            }
        }
    }

    private async save(draft: ProviderConfiguration): Promise<void> {
        const native = binding();
        if (!native || this.operation) return;

        const revision = ++this.revision;
        this.operation = 'save';
        this.setNotice(translate('provider_settings_saving_configuration'));
        this.render();

        try {
            const saved = await native.ConfigureProvider({ ...draft });
            publishProvidersChanged();
            if (revision !== this.revision) return;

            this.providers = this.providers.map(item => item.id === saved.id ? saved : item);
            this.draft = undefined;
            this.setNotice(translate('provider_settings_saved_name', { name: saved.name }));
        } catch (error) {
            if (revision !== this.revision) return;

            this.setNotice(errorText(error), true);
        } finally {
            if (revision === this.revision) {
                this.operation = undefined;
                this.render();
            }
        }
    }
}

let settings: ProviderSettings | undefined;

export function installProviderSettings(layoutSettings?: LayoutSettingsController): ProviderSettings {
    settings ??= new ProviderSettings(layoutSettings);
    return settings;
}
