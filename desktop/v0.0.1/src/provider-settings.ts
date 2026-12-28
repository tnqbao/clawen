import { providerMark } from './provider-mark.js';
import { setupButton as button, setupElement as node } from './setup-elements.js';
import { runtimeBinding, errorText, type ProviderConfiguration, type ProviderSetting, type RuntimeBinding } from './runtime-client.js';

type ProviderSettingsBinding = Required<Pick<RuntimeBinding,
    'ListProviderSettings' | 'ConfigureProvider' | 'PickProviderExecutable'>>;

type SettingsSection = 'providers' | 'about';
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
    private readonly dialog = node('dialog', 'provider-settings');
    private readonly title = node('h1', 'setup-heading', 'Providers');
    private readonly subtitle = node('p', 'setup-subtitle');
    private readonly body = node('div', 'provider-settings-body');
    private readonly notice = node('p', 'setup-notice');
    private readonly nav = new Map<SettingsSection, HTMLButtonElement>();
    private section: SettingsSection = 'providers';
    private providers: ProviderSetting[] = [];
    private draft?: ProviderConfiguration;
    private operation?: Operation;
    private revision = 0;
    private opener?: HTMLElement;
    private message = '';
    private error = false;

    constructor() {
        this.dialog.id = 'providerSettingsDialog';
        this.title.id = 'providerSettingsTitle';
        this.dialog.setAttribute('aria-labelledby', this.title.id);
        this.notice.setAttribute('role', 'status');
        this.notice.setAttribute('aria-live', 'polite');

        const rail = node('aside', 'provider-settings-rail');
        const label = node('strong', 'provider-settings-brand', 'Cài đặt');
        const navigation = node('nav', 'provider-settings-nav');
        navigation.setAttribute('aria-label', 'Mục cài đặt');

        for (const [section, text] of [
            ['providers', 'Providers'],
            ['about', 'Giới thiệu'],
        ] as const) {
            const item = button(text, 'provider-settings-nav-item');
            item.dataset.section = section;
            item.addEventListener('click', () => this.selectSection(section));
            this.nav.set(section, item);
            navigation.append(item);
        }

        rail.append(label, navigation, node('span', 'provider-settings-local', 'CLAWEN · LOCAL WORKSPACE'));

        const main = node('section', 'provider-settings-main');
        const header = node('header', 'provider-settings-header');
        const heading = node('div');
        heading.append(this.title, this.subtitle);
        const close = button('×', 'setup-close');
        close.setAttribute('aria-label', 'Đóng cài đặt');
        close.addEventListener('click', () => this.dialog.close());
        header.append(heading, close);

        main.append(header, this.notice, this.body);
        this.dialog.append(rail, main);
        document.body.append(this.dialog);

        this.dialog.addEventListener('close', () => {
            this.revision++;
            this.operation = undefined;
            this.draft = undefined;
            this.opener?.focus();
            this.opener = undefined;
        });

        window.addEventListener(OPEN_SETTINGS, event => {
            const requested = (event as CustomEvent<{ section?: string }>).detail?.section;
            this.open(requested === 'about' ? 'about' : 'providers');
        });
    }

    get connected(): boolean {
        return !!binding();
    }

    open(section: SettingsSection = 'providers'): void {
        if (!this.dialog.open) {
            this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
            this.dialog.showModal();
        }

        this.selectSection(section);
    }

    private selectSection(section: SettingsSection): void {
        if (this.operation) return;

        this.section = section;
        this.draft = undefined;
        this.setNotice('');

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
        this.title.textContent = this.section === 'providers' ? 'Providers' : 'Giới thiệu';
        this.subtitle.textContent = this.section === 'providers'
            ? 'Quản lý CLI agent và đường dẫn executable trên máy này.'
            : 'Không gian làm việc local-first của bạn.';

        for (const [section, item] of this.nav) {
            item.setAttribute('aria-current', section === this.section ? 'page' : 'false');
            item.disabled = !!this.operation;
        }

        this.notice.textContent = this.message;
        this.notice.classList.toggle('setup-error', this.error);
        this.notice.hidden = !this.message;
        this.body.replaceChildren();

        if (this.section === 'about') {
            this.renderAbout();
            return;
        }

        const provider = this.providers.find(item => item.id === this.draft?.id);
        if (provider && this.draft) {
            this.renderEditor(provider, this.draft);
            return;
        }

        this.renderList();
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

export function installProviderSettings(): ProviderSettings {
    settings ??= new ProviderSettings();
    return settings;
}
