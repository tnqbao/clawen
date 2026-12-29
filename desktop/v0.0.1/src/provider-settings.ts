import { APP_VERSION } from './version.js';
import { locale, t, type Locale } from './i18n.js';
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
    general: { title: t("General", 'Tổng quan'), description: t("General workspace preferences.", 'Thiết lập chung cho không gian làm việc.'), icon: 'M3 9l7-6 7 6v8H3zM8 17v-5h4v5', group: t("Application", 'Ứng dụng') },
    appearance: { title: t("Appearance", 'Giao diện'), description: t("Workspace theme and layout.", 'Màu sắc và bố cục workspace.'), icon: 'M10 3a7 7 0 1 0 7 7h-7zM13 3v4h4', group: t("Application", 'Ứng dụng') },
    shortcuts: {
        title: t('Keyboard shortcuts', 'Phím tắt'),
        description: t('Built-in shortcuts for chat and the workspace.', 'Phím tắt có sẵn cho hội thoại và workspace.'),
        icon: 'M2.5 5.5h15v9h-15zM5 8h1m2 0h1m2 0h1m2 0h1M5 11h1m2 0h4m2 0h1',
        group: t('Application', 'Ứng dụng'),
    },
    agents: { title: 'AI agents', description: t("Create agents and configure their roles, skills, AI providers and permissions.", 'Tạo agent và cấu hình vai trò, kỹ năng, provider AI và quyền hạn.'), icon: 'M4 6h12v11H4zM8 10h.1m4 0h.1M7 14h6M10 3v3', group: 'Agents' },
    providers: { title: 'Providers', description: t("Manage agent CLIs and local authentication.", 'Quản lý CLI agent và xác thực trên máy.'), icon: 'M7 3v5m6-5v5M5 8h10v3a5 5 0 0 1-10 0zm5 8v3', group: 'Agents' },
    projects: { title: t("Projects & workspaces", 'Dự án & workspace'), description: t("Manage project teams and local working directories.", 'Quản lý đội ngũ dự án và thư mục làm việc cục bộ.'), icon: 'M3 6h5l2 2h7v9H3z', group: 'Workspace' },
    hosts: { title: t('Workspace hosts', 'Máy chủ workspace'), description: t('Manage local, WSL and SSH host profiles.', 'Quản lý cấu hình host cục bộ, WSL và SSH.'), icon: 'M3 4h14v5H3zM3 11h14v5H3zM6 6.5h.1M6 13.5h.1', group: 'Workspace' },
    about: { title: t("About", 'Giới thiệu'), description: t("About Clawen and local-first data.", 'Thông tin về Clawen và dữ liệu local-first.'), icon: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm0 6v5m0-7h.01', group: t("Information", 'Thông tin') },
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
    if (!provider.enabled) return provider.installed ? t("Disabled · CLI available", 'Đã tắt · CLI khả dụng') : t("Disabled · CLI missing", 'Đã tắt · Thiếu CLI');

    return provider.installed ? t("CLI detected", 'Đã phát hiện CLI') : t("CLI not found", 'Chưa tìm thấy CLI');
}

function statusBadge(provider: ProviderSetting): HTMLElement {
    const badge = node('span', 'setup-badge', stateLabel(provider));
    badge.dataset.state = !provider.enabled ? 'disabled' : provider.installed ? 'ready' : 'missing';
    return badge;
}

function authenticationLabel(provider: ProviderSetting): string {
    if (!provider.enabled || !provider.installed) return t("Sign-in not checked", 'Chưa kiểm tra đăng nhập');

    switch (provider.authStatus) {
        case 'authenticated': return t("CLI reports signed in", 'CLI báo đã đăng nhập');
        case 'unauthenticated': return t("CLI reports signed out", 'CLI báo chưa đăng nhập');
        default: return t("Sign-in not checked", 'Chưa kiểm tra đăng nhập');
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
        back.append(settingsIcon('M13 4l-6 6 6 6M7 10h10'), node('span', '', t("Back to app", 'Quay lại ứng dụng')));
        back.addEventListener('click', () => this.close());

        const searchBox = node('label', 'settings-search');
        this.search.type = 'search';
        this.search.placeholder = t("Search settings", 'Tìm cài đặt');
        this.search.setAttribute('aria-label', t("Search settings", 'Tìm cài đặt'));
        this.search.addEventListener('input', () => this.filterNavigation());
        searchBox.append(settingsIcon('M8.5 3a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zm4 10 4.5 4.5'), this.search);

        const navigation = node('nav', 'provider-settings-nav');
        navigation.setAttribute('aria-label', t("Settings sections", 'Mục cài đặt'));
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
        breadcrumb.append(node('span', '', t("Settings", 'Cài đặt')), settingsIcon('m8 5 5 5-5 5'), this.crumb);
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
            this.setNotice(t("Desktop runtime is unavailable. Open Clawen to manage providers.", 'Chưa kết nối runtime desktop. Mở Clawen để quản lý provider.'));
            this.render();
            return;
        }

        const revision = ++this.revision;
        this.operation = 'refresh';
        this.setNotice(t("Checking local providers…", 'Đang kiểm tra provider trên máy…'));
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
        const providers = button(t("Manage", 'Quản lý'));
        providers.addEventListener('click', () => this.selectSection('providers'));
        const workspace = button(t("Manage", 'Quản lý'));
        workspace.addEventListener('click', () => this.selectSection('projects'));

        const language = node('select', 'settings-language');
        language.setAttribute('aria-label', t('Language', 'Ngôn ngữ'));
        for (const [value, label] of [['en', 'English'], ['vi', 'Tiếng Việt']] as const) {
            const option = node('option', '', label);
            option.value = value;
            language.append(option);
        }
        language.value = locale();
        language.addEventListener('change', () => window.dispatchEvent(
            new CustomEvent<Locale>('clawen:request-language', { detail: language.value as Locale })
        ));

        this.settingGroup(t('Application', 'Ứng dụng'),
            this.row('Clawen', 'Local AI agent workspace', node('span', 'setup-muted', `v${APP_VERSION}`)),
            this.row(t('Language', 'Ngôn ngữ'), t('Choose the app interface language.', 'Chọn ngôn ngữ giao diện ứng dụng.'), language));
        this.settingGroup(t("Workspace", 'Không gian làm việc'),
            this.row('AI Providers', t("Connect to agent CLIs installed on this computer.", 'Kết nối với CLI agent đã cài trên máy.'), providers),
            this.row(t("Projects and workspaces", 'Dự án và workspace'), t("Register and manage working directories.", 'Đăng ký và quản lý thư mục làm việc.'), workspace));
        this.settingGroup(t("Chat", 'Hội thoại'),
            this.row(SHORTCUTS.sendMessage.label, SHORTCUTS.sendMessage.description, node('kbd', '', shortcutLabel('sendMessage'))),
            this.row(t("Sessions", 'Phiên làm việc'), t("Chats and preferences are stored locally.", 'Hội thoại và thiết lập lưu trên máy.'), node('span', 'setup-muted', 'Local-first')));
    }

    private renderShortcuts(): void {
        const groups: Record<ShortcutScope, string> = {
            chat: t('Chat tabs', 'Tab hội thoại'),
            composer: t('Composer', 'Soạn tin'),
            workspace: t('Workspace', 'Không gian làm việc'),
        };

        for (const scope of Object.keys(groups) as ShortcutScope[]) {
            const rows = shortcutsFor(scope).map(id => {
                const binding = SHORTCUTS[id];
                return this.row(binding.label, binding.description, node('kbd', 'shortcut-key', shortcutLabel(id)));
            });
            this.settingGroup(groups[scope], ...rows);
        }

        this.body.append(node('p', 'setup-muted', t(
            'Workspace shortcuts do not run inside dialogs, settings fields, or the terminal.',
            'Phím tắt workspace không hoạt động trong hộp thoại, ô cài đặt hoặc terminal.',
        )));
    }

    private renderAppearance(): void {
        const themes = node('div', 'settings-themes');
        themes.setAttribute('role', 'group');
        themes.setAttribute('aria-label', t('Color theme', 'Chủ đề màu'));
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

        this.settingGroup(t('Theme', 'Chủ đề'),
            this.row(t('Color theme', 'Chủ đề màu'),
                t('Applies to the interface, chat, code and terminal.', 'Áp dụng cho giao diện, hội thoại, mã nguồn và terminal.'), themes));
        if (this.layoutSettings) mountLayoutSettings(this.body, this.layoutSettings);
    }

    private renderAbout(): void {
        const info = node('article', 'setup-card provider-about');
        info.append(
            node('h2', '', 'Clawen'),
            node('p', '', t("Chat with installed agent CLIs, select a workspace, and monitor sessions from the office.", 'Chat với agent CLI đã cài, chọn workspace riêng và theo dõi phiên làm việc từ văn phòng.')),
            node('h3', '', t("Local data", 'Dữ liệu trên máy')),
            node('p', '', t("Chat history and provider settings are stored locally. Clawen does not copy or store your API keys.", 'Lịch sử hội thoại và thiết lập provider được lưu cục bộ. Clawen không sao chép hoặc lưu khóa API của bạn.')),
            node('h3', '', t("Permissions and authentication", 'Quyền và xác thực')),
            node('p', '', t("Providers use existing CLI authentication. Clawen does not install or sign in automatically. Agents use restricted permissions; the local terminal runs only commands you enter.", 'Provider sử dụng đăng nhập hiện có của CLI. Clawen không tự cài đặt hoặc đăng nhập. Chat agent dùng chế độ quyền hạn chế; terminal cục bộ chỉ chạy lệnh bạn nhập.')),
        );
        this.body.append(info);
    }

    private renderList(): void {
        const available = this.providers.filter(item => item.enabled && item.installed).length;
        const toolbar = node('div', 'provider-list-toolbar');
        const count = node('span', 'setup-muted', this.connected
            ? t(`${available} CLI detected · ${this.providers.length} supported`, `${available} CLI được phát hiện · ${this.providers.length} được hỗ trợ`)
            : t("Runtime unavailable", 'Runtime chưa khả dụng'));
        const actions = node('div', 'provider-toolbar-actions');
        const refresh = button(t("Refresh", 'Làm mới'));
        refresh.disabled = !!this.operation || !this.connected;
        refresh.addEventListener('click', () => void this.refresh());

        const catalog = node('details', 'provider-catalog');
        const summary = node('summary', 'setup-primary', t("+ Add provider", '+ Thêm provider'));
        summary.setAttribute('aria-label', t("Add provider", 'Thêm provider'));
        catalog.append(summary);

        if (!this.connected || !this.providers.length || this.operation) {
            catalog.classList.add('setup-disabled');
            summary.setAttribute('aria-disabled', 'true');
            summary.addEventListener('click', event => event.preventDefault());
        } else {
            const options = node('div', 'provider-catalog-options');

            for (const provider of this.providers) {
                const option = button(provider.name, 'provider-catalog-option');
                option.append(node('small', 'setup-muted', provider.enabled ? t("Enabled · configure", 'Đã bật · cấu hình') : t("Add provider", 'Thêm provider')));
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
                node('strong', '', this.connected ? t("No providers to display", 'Chưa có provider để hiển thị') : t("Desktop not connected", 'Chưa kết nối desktop')),
                node('p', '', this.connected
                    ? t("Refresh to check supported CLIs.", 'Làm mới để kiểm tra các CLI được hỗ trợ.')
                    : t("Providers can only be configured in the Clawen desktop app.", 'Provider chỉ được cấu hình trong ứng dụng desktop Clawen.')),
            );
            this.body.append(empty);
            return;
        }

        const list = node('div', 'provider-card-list');

        for (const provider of this.providers) list.append(this.providerCard(provider));

        this.body.append(
            list,
            node('p', 'provider-local-explanation', t("Clawen uses existing CLIs and authentication. Detecting an executable does not confirm sign-in or API access. Authentication is checked only on request.", 'Clawen sử dụng CLI và xác thực hiện có. Phát hiện executable không xác nhận đăng nhập hoặc quyền sử dụng API. Chỉ kiểm tra xác thực khi bạn yêu cầu.')),
        );
    }

    private providerCard(provider: ProviderSetting): HTMLElement {
        const card = node('article', 'setup-card provider-card');
        card.dataset.provider = provider.id;
        const mark = providerMark(provider.id);
        const info = node('div', 'provider-card-info');
        const heading = node('div', 'provider-card-heading');
        heading.append(node('h2', '', provider.name), statusBadge(provider));

        const path = node('span', 'provider-card-path', provider.executablePath || t("Executable not found", 'Không tìm thấy executable'));
        path.title = provider.executablePath;
        const sourceLabel = {
            custom: t("Custom path", 'Đường dẫn tùy chỉnh'),
            path: t("Automatically via PATH", 'Tự động qua PATH'),
            'desktop-app': t("Bundled with desktop app", 'Đi kèm ứng dụng desktop'),
        }[provider.source];
        const source = node('small', 'setup-muted', sourceLabel);
        const auth = node('small', 'provider-auth-label', authenticationLabel(provider));
        auth.dataset.auth = provider.authStatus || 'not_checked';
        info.append(heading, path, source, auth);

        const controls = node('div', 'provider-card-actions');
        const check = button(t("Check sign-in", 'Kiểm tra đăng nhập'));
        check.dataset.authProvider = provider.id;
        check.disabled = !!this.operation || !provider.enabled || !provider.installed || !runtimeBinding()?.CheckProviderAuthentication;
        check.addEventListener('click', () => void this.checkAuthentication(provider.id));
        const configure = button(provider.enabled ? t("Configure", 'Cấu hình') : t("Add provider", 'Thêm provider'));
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
        const back = button(t("← All providers", '← Tất cả provider'), 'setup-back');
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
            node('strong', '', t("Enable provider", 'Bật provider')),
            node('small', 'setup-muted', t("Allow new chats and requests through this CLI. Disabling it does not delete history.", 'Cho phép tạo hội thoại mới và gửi yêu cầu qua CLI này. Tắt không xóa lịch sử.')),
        );
        const enabled = node('input');
        enabled.id = 'providerEnabled';
        enabled.type = 'checkbox';
        enabled.checked = draft.enabled;
        enabled.disabled = !!this.operation;
        enableRow.append(enableText, enabled);

        const pathSection = node('div', 'provider-path-section');
        const pathHeading = node('h3', '', 'Executable');
        const path = node('output', 'provider-path-value', draft.executablePath || t("Auto-detect", 'Tự động phát hiện'));
        path.id = 'providerExecutablePath';
        path.setAttribute('aria-label', t("Executable path", 'Đường dẫn executable'));
        path.title = draft.executablePath;
        pathSection.append(pathHeading, path);

        if (!draft.executablePath && provider.source !== 'custom' && provider.executablePath) {
            pathSection.append(node('small', 'setup-muted', t(`Detected path: ${provider.executablePath}`, `Đường dẫn phát hiện: ${provider.executablePath}`)));
        }

        const pathActions = node('div', 'provider-path-actions');
        const choose = button(t("Choose executable", 'Chọn executable'));
        choose.id = 'providerPickExecutable';
        choose.disabled = !!this.operation;
        choose.addEventListener('click', () => void this.pickExecutable(draft));

        const reset = button(t("Auto-detect", 'Tự động phát hiện'));
        reset.id = 'providerResetPath';
        reset.disabled = !!this.operation || !draft.executablePath;
        reset.addEventListener('click', () => {
            draft.executablePath = '';
            this.setNotice('');
            this.render();
        });

        pathActions.append(choose, reset);
        pathSection.append(pathActions, node('small', 'setup-muted', t("Select the executable of an installed CLI. The path is validated on save.", 'Chỉ chọn executable của CLI đã cài. Đường dẫn được xác thực khi lưu.')));

        const footer = node('div', 'provider-editor-footer');
        const cancel = button(t("Cancel", 'Hủy'));
        cancel.disabled = !!this.operation;
        cancel.addEventListener('click', () => this.cancelEdit());
        const save = button(t("Save changes", 'Lưu thay đổi'), 'setup-primary');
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
        this.body.append(editor, node('p', 'provider-local-explanation', t("Clawen will not install a CLI, sign in, or change API keys. Status updates after saving.", 'Không tự cài CLI, đăng nhập hoặc thay đổi khóa API. Trạng thái sẽ được cập nhật sau khi lưu.')));
    }

    private async checkAuthentication(id: string): Promise<void> {
        const native = runtimeBinding();
        if (!native?.CheckProviderAuthentication || this.operation) return;

        const revision = ++this.revision;
        this.operation = 'auth';
        this.setNotice(t("Checking CLI sign-in status…", 'Đang kiểm tra trạng thái đăng nhập do CLI báo cáo…'));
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
        this.setNotice(t("Choosing executable…", 'Đang chọn executable…'));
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
        this.setNotice(t("Saving configuration…", 'Đang lưu cấu hình…'));
        this.render();

        try {
            const saved = await native.ConfigureProvider({ ...draft });
            publishProvidersChanged();
            if (revision !== this.revision) return;

            this.providers = this.providers.map(item => item.id === saved.id ? saved : item);
            this.draft = undefined;
            this.setNotice(t(`Saved ${saved.name}.`, `Đã lưu ${saved.name}.`));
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
