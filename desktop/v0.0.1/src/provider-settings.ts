import { mountLayoutSettings, type LayoutSettingsController } from './layout-settings.js';
import { mountRosterSettings } from './roster-dialog.js';
import { providerMark } from './provider-mark.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import { runtimeBinding, errorText, type ProviderConfiguration, type ProviderSetting, type RuntimeBinding } from './runtime-client.js';

type ProviderSettingsBinding = Required<Pick<RuntimeBinding,
    'ListProviderSettings' | 'ConfigureProvider' | 'PickProviderExecutable'>>;

type SettingsSection = 'general' | 'appearance' | 'agents' | 'providers' | 'projects' | 'about';

const SECTIONS: Record<SettingsSection, { title: string; description: string; icon: string; group: string }> = {
    general: { title: 'Tổng quan', description: 'Thiết lập chung cho không gian làm việc.', icon: 'M3 9l7-6 7 6v8H3zM8 17v-5h4v5', group: 'Ứng dụng' },
    appearance: { title: 'Giao diện', description: 'Màu sắc và bố cục workspace.', icon: 'M10 3a7 7 0 1 0 7 7h-7zM13 3v4h4', group: 'Ứng dụng' },
    agents: { title: 'AI agents', description: 'Quản lý đội ngũ AI, persona và quyền hạn.', icon: 'M4 6h12v11H4zM8 10h.1m4 0h.1M7 14h6M10 3v3', group: 'Agents' },
    providers: { title: 'Providers', description: 'Quản lý CLI agent và xác thực trên máy.', icon: 'M7 3v5m6-5v5M5 8h10v3a5 5 0 0 1-10 0zm5 8v3', group: 'Agents' },
    projects: { title: 'Dự án & workspace', description: 'Quản lý các thư mục làm việc cục bộ.', icon: 'M3 6h5l2 2h7v9H3z', group: 'Workspace' },
    about: { title: 'Giới thiệu', description: 'Thông tin về Clawen và dữ liệu local-first.', icon: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm0 6v5m0-7h.01', group: 'Thông tin' },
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
    if (!provider.enabled) return provider.installed ? 'Đã tắt · CLI khả dụng' : 'Đã tắt · Thiếu CLI';

    return provider.installed ? 'Đã phát hiện CLI' : 'Chưa tìm thấy CLI';
}

function statusBadge(provider: ProviderSetting): HTMLElement {
    const badge = node('span', 'setup-badge', stateLabel(provider));
    badge.dataset.state = !provider.enabled ? 'disabled' : provider.installed ? 'ready' : 'missing';
    return badge;
}

function authenticationLabel(provider: ProviderSetting): string {
    if (!provider.enabled || !provider.installed) return 'Chưa kiểm tra đăng nhập';

    switch (provider.authStatus) {
        case 'authenticated': return 'CLI báo đã đăng nhập';
        case 'unauthenticated': return 'CLI báo chưa đăng nhập';
        default: return 'Chưa kiểm tra đăng nhập';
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
        back.append(settingsIcon('M13 4l-6 6 6 6M7 10h10'), node('span', '', 'Quay lại ứng dụng'));
        back.addEventListener('click', () => this.close());

        const searchBox = node('label', 'settings-search');
        this.search.type = 'search';
        this.search.placeholder = 'Tìm cài đặt';
        this.search.setAttribute('aria-label', 'Tìm cài đặt');
        this.search.addEventListener('input', () => this.filterNavigation());
        searchBox.append(settingsIcon('M8.5 3a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zm4 10 4.5 4.5'), this.search);

        const navigation = node('nav', 'provider-settings-nav');
        navigation.setAttribute('aria-label', 'Mục cài đặt');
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
        footer.append(logo, node('span', '', 'Clawen · v0.0.2'));
        rail.append(back, searchBox, navigation, footer);

        const main = node('section', 'provider-settings-main');
        const topbar = node('header', 'provider-settings-topbar');
        const breadcrumb = node('div', 'settings-breadcrumb');
        breadcrumb.append(node('span', '', 'Cài đặt'), settingsIcon('m8 5 5 5-5 5'), this.crumb);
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
            const requested = (event as CustomEvent<{ section?: string }>).detail?.section;
            this.open(isSection(requested) ? requested : 'general');
        });
        window.addEventListener('clawen:close-settings', () => this.close());
        document.getElementById('railTerminal')?.addEventListener('click', () => this.close(), true);
        document.addEventListener('keydown', event => {
            if (this.page.hidden || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;

            event.preventDefault();
            this.close();
        });
    }

    get connected(): boolean { return !!binding(); }

    open(section: SettingsSection = 'general'): void {
        if (this.page.hidden) {
            this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
            this.page.hidden = false;
            document.body.classList.add('settings-active');
            this.search.value = '';
            this.filterNavigation();
            document.getElementById('settingsBottom')?.setAttribute('aria-pressed', 'true');
            window.dispatchEvent(new CustomEvent('clawen:settings-visibility'));
        }

        this.selectSection(section);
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

    private selectSection(section: SettingsSection): void {
        if (this.operation) return;

        this.section = section;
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
            this.setNotice('Chưa kết nối runtime desktop. Mở Clawen để quản lý provider.');
            this.render();
            return;
        }

        const revision = ++this.revision;
        this.operation = 'refresh';
        this.setNotice('Đang kiểm tra provider trên máy…');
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
            case 'agents': mountRosterSettings(this.body, 'agents', () => this.close()); return;
            case 'projects': mountRosterSettings(this.body, 'projects', () => this.close()); return;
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
        const providers = button('Quản lý');
        providers.addEventListener('click', () => this.selectSection('providers'));
        const workspace = button('Quản lý');
        workspace.addEventListener('click', () => this.selectSection('projects'));

        this.settingGroup('Ứng dụng', this.row('Clawen', 'Local AI agent workspace', node('span', 'setup-muted', 'v0.0.2')));
        this.settingGroup('Không gian làm việc',
            this.row('AI Providers', 'Kết nối với CLI agent đã cài trên máy.', providers),
            this.row('Dự án và workspace', 'Đăng ký và quản lý thư mục làm việc.', workspace));
        this.settingGroup('Hội thoại',
            this.row('Gửi tin nhắn', 'Shift hoặc Ctrl + Enter để xuống dòng.', node('kbd', '', 'Enter')),
            this.row('Phiên làm việc', 'Hội thoại và thiết lập lưu trên máy.', node('span', 'setup-muted', 'Local-first')));
    }

    private renderAppearance(): void {
        const theme = node('div', 'settings-segmented');
        const dark = document.body.classList.contains('dark');
        for (const mode of ['light', 'dark'] as const) {
            const choice = button(mode === 'light' ? 'Sáng' : 'Tối', 'settings-choice');
            choice.setAttribute('aria-pressed', String(dark === (mode === 'dark')));
            choice.addEventListener('click', () => {
                if (document.body.classList.contains('dark') !== (mode === 'dark')) document.getElementById('themeButton')?.click();
                this.render();
            });
            theme.append(choice);
        }

        this.settingGroup('Chủ đề', this.row('Giao diện ứng dụng', 'Áp dụng cho chat, workspace và văn phòng.', theme));
        if (this.layoutSettings) mountLayoutSettings(this.body, this.layoutSettings);
    }

    private renderAbout(): void {
        const info = node('article', 'setup-card provider-about');
        info.append(
            node('h2', '', 'Clawen'),
            node('p', '', 'Chat với agent CLI đã cài, chọn workspace riêng và theo dõi phiên làm việc từ văn phòng.'),
            node('h3', '', 'Dữ liệu trên máy'),
            node('p', '', 'Lịch sử hội thoại và thiết lập provider được lưu cục bộ. Clawen không sao chép hoặc lưu khóa API của bạn.'),
            node('h3', '', 'Quyền và xác thực'),
            node('p', '', 'Provider sử dụng đăng nhập hiện có của CLI. Clawen không tự cài đặt hoặc đăng nhập. Chat agent dùng chế độ quyền hạn chế; terminal cục bộ chỉ chạy lệnh bạn nhập.'),
        );
        this.body.append(info);
    }

    private renderList(): void {
        const available = this.providers.filter(item => item.enabled && item.installed).length;
        const toolbar = node('div', 'provider-list-toolbar');
        const count = node('span', 'setup-muted', this.connected
            ? `${available} CLI được phát hiện · ${this.providers.length} được hỗ trợ`
            : 'Runtime chưa khả dụng');
        const actions = node('div', 'provider-toolbar-actions');
        const refresh = button('Làm mới');
        refresh.disabled = !!this.operation || !this.connected;
        refresh.addEventListener('click', () => void this.refresh());

        const catalog = node('details', 'provider-catalog');
        const summary = node('summary', 'setup-primary', '+ Thêm provider');
        summary.setAttribute('aria-label', 'Thêm provider');
        catalog.append(summary);

        if (!this.connected || !this.providers.length || this.operation) {
            catalog.classList.add('setup-disabled');
            summary.setAttribute('aria-disabled', 'true');
            summary.addEventListener('click', event => event.preventDefault());
        } else {
            const options = node('div', 'provider-catalog-options');

            for (const provider of this.providers) {
                const option = button(provider.name, 'provider-catalog-option');
                option.append(node('small', 'setup-muted', provider.enabled ? 'Đã bật · cấu hình' : 'Thêm provider'));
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
                node('strong', '', this.connected ? 'Chưa có provider để hiển thị' : 'Chưa kết nối desktop'),
                node('p', '', this.connected
                    ? 'Làm mới để kiểm tra các CLI được hỗ trợ.'
                    : 'Provider chỉ được cấu hình trong ứng dụng desktop Clawen.'),
            );
            this.body.append(empty);
            return;
        }

        const list = node('div', 'provider-card-list');

        for (const provider of this.providers) list.append(this.providerCard(provider));

        this.body.append(
            list,
            node('p', 'provider-local-explanation', 'Clawen sử dụng CLI và xác thực hiện có. Phát hiện executable không xác nhận đăng nhập hoặc quyền sử dụng API. Chỉ kiểm tra xác thực khi bạn yêu cầu.'),
        );
    }

    private providerCard(provider: ProviderSetting): HTMLElement {
        const card = node('article', 'setup-card provider-card');
        card.dataset.provider = provider.id;
        const mark = providerMark(provider.id);
        const info = node('div', 'provider-card-info');
        const heading = node('div', 'provider-card-heading');
        heading.append(node('h2', '', provider.name), statusBadge(provider));

        const path = node('span', 'provider-card-path', provider.executablePath || 'Không tìm thấy executable');
        path.title = provider.executablePath;
        const source = node('small', 'setup-muted', provider.source === 'custom' ? 'Đường dẫn tùy chỉnh' : 'Tự động qua PATH');
        const auth = node('small', 'provider-auth-label', authenticationLabel(provider));
        auth.dataset.auth = provider.authStatus || 'not_checked';
        info.append(heading, path, source, auth);

        const controls = node('div', 'provider-card-actions');
        const check = button('Kiểm tra đăng nhập');
        check.dataset.authProvider = provider.id;
        check.disabled = !!this.operation || !provider.enabled || !provider.installed || !runtimeBinding()?.CheckProviderAuthentication;
        check.addEventListener('click', () => void this.checkAuthentication(provider.id));
        const configure = button(provider.enabled ? 'Cấu hình' : 'Thêm provider');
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
        const back = button('← Tất cả provider', 'setup-back');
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
            node('strong', '', 'Bật provider'),
            node('small', 'setup-muted', 'Cho phép tạo hội thoại mới và gửi yêu cầu qua CLI này. Tắt không xóa lịch sử.'),
        );
        const enabled = node('input');
        enabled.id = 'providerEnabled';
        enabled.type = 'checkbox';
        enabled.checked = draft.enabled;
        enabled.disabled = !!this.operation;
        enableRow.append(enableText, enabled);

        const pathSection = node('div', 'provider-path-section');
        const pathHeading = node('h3', '', 'Executable');
        const path = node('output', 'provider-path-value', draft.executablePath || 'Tự động phát hiện qua PATH');
        path.id = 'providerExecutablePath';
        path.setAttribute('aria-label', 'Đường dẫn executable');
        path.title = draft.executablePath;
        pathSection.append(pathHeading, path);

        if (!draft.executablePath && provider.source === 'path' && provider.executablePath) {
            pathSection.append(node('small', 'setup-muted', `Đường dẫn phát hiện: ${provider.executablePath}`));
        }

        const pathActions = node('div', 'provider-path-actions');
        const choose = button('Chọn executable');
        choose.id = 'providerPickExecutable';
        choose.disabled = !!this.operation;
        choose.addEventListener('click', () => void this.pickExecutable(draft));

        const reset = button('Dùng PATH');
        reset.id = 'providerResetPath';
        reset.disabled = !!this.operation || !draft.executablePath;
        reset.addEventListener('click', () => {
            draft.executablePath = '';
            this.setNotice('');
            this.render();
        });

        pathActions.append(choose, reset);
        pathSection.append(pathActions, node('small', 'setup-muted', 'Chỉ chọn executable của CLI đã cài. Đường dẫn được xác thực khi lưu.'));

        const footer = node('div', 'provider-editor-footer');
        const cancel = button('Hủy');
        cancel.disabled = !!this.operation;
        cancel.addEventListener('click', () => this.cancelEdit());
        const save = button('Lưu thay đổi', 'setup-primary');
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
        this.body.append(editor, node('p', 'provider-local-explanation', 'Không tự cài CLI, đăng nhập hoặc thay đổi khóa API. Trạng thái sẽ được cập nhật sau khi lưu.'));
    }

    private async checkAuthentication(id: string): Promise<void> {
        const native = runtimeBinding();
        if (!native?.CheckProviderAuthentication || this.operation) return;

        const revision = ++this.revision;
        this.operation = 'auth';
        this.setNotice('Đang kiểm tra trạng thái đăng nhập do CLI báo cáo…');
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
        this.setNotice('Đang chọn executable…');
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
        this.setNotice('Đang lưu cấu hình…');
        this.render();

        try {
            const saved = await native.ConfigureProvider({ ...draft });
            publishProvidersChanged();
            if (revision !== this.revision) return;

            this.providers = this.providers.map(item => item.id === saved.id ? saved : item);
            this.draft = undefined;
            this.setNotice(`Đã lưu ${saved.name}.`);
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
