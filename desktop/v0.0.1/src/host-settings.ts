import { t } from './i18n.js';
import { runtimeBinding, errorText } from './runtime-client.js';
import { setupElement as node, setupButton as button } from './setup-elements.js';

type HostKind = 'local' | 'wsl' | 'ssh';
interface HostProfile {
    id: string;
    kind: HostKind;
    name: string;
    distribution?: string;
    host?: string;
    user?: string;
    port?: number;
    projectPath?: string;
}
interface Host extends HostProfile {
    canTest: boolean;
    canExecute: boolean;
}
interface Discovery {
    supported: boolean;
    available: boolean;
    distributions: string[];
    status: string;
}
interface ProbeResult {
    reachable: boolean;
    canExecute: boolean;
    status: 'helper_missing' | 'timeout' | 'unreachable' | 'path_reachable';
}
interface HostBinding {
    ListWorkspaceHosts(): Promise<Host[]>;
    SaveWorkspaceHost(profile: HostProfile): Promise<Host>;
    DeleteWorkspaceHost(id: string): Promise<void>;
    DiscoverWorkspaceWSL(): Promise<Discovery>;
    TestWorkspaceHost(id: string): Promise<ProbeResult>;
}

function binding(): HostBinding | undefined {
    const native = runtimeBinding() as unknown as Partial<HostBinding> | undefined;
    if (!native || typeof native.ListWorkspaceHosts !== 'function' ||
        typeof native.SaveWorkspaceHost !== 'function' || typeof native.DeleteWorkspaceHost !== 'function' ||
        typeof native.DiscoverWorkspaceWSL !== 'function' || typeof native.TestWorkspaceHost !== 'function') return;
    return native as HostBinding;
}

function kindLabel(kind: HostKind): string {
    switch (kind) {
        case 'local': return t('Local', 'Cục bộ');
        case 'wsl': return 'WSL';
        case 'ssh': return 'SSH';
    }
}

function probeLabel(result: ProbeResult): string {
    switch (result.status) {
        case 'path_reachable': return t('Directory reachable · remote execution unavailable', 'Truy cập được thư mục · chưa hỗ trợ chạy từ xa');
        case 'helper_missing': return t('Local host helper not available', 'Chưa có công cụ kết nối cục bộ');
        case 'timeout': return t('Directory check timed out', 'Kiểm tra thư mục quá thời gian');
        case 'unreachable': return t('Could not reach the directory. Check the path, host key and SSH public-key access, or WSL installation.', 'Không truy cập được thư mục. Kiểm tra đường dẫn, host key, khóa SSH hoặc WSL.');
    }
}

function emptyProfile(): HostProfile {
    return { id: '', name: '', kind: 'wsl', projectPath: '', distribution: '' };
}

export function mountHostSettings(container: HTMLElement): void {
    const view = node('section', 'host-settings');
    const notice = node('p', 'setup-notice');
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');
    notice.hidden = true;
    const body = node('div', 'host-settings-body');
    view.append(notice, body);
    container.append(view);
    const native = binding();
    if (!native) {
        body.append(node('p', 'setup-muted', t('Host management requires the desktop runtime.', 'Quản lý host cần runtime desktop.')));
        return;
    }

    let hosts: Host[] = [];
    let busy = false;
    let draft: HostProfile | undefined;
    let removing = '';
    let discovered: string[] = [];
    const results = new Map<string, ProbeResult>();

    function message(text: string, error = false): void {
        notice.hidden = !text;
        notice.textContent = text;
        notice.classList.toggle('setup-error', error);
    }

    async function perform(operation: () => Promise<void>): Promise<void> {
        if (busy || !view.isConnected) return;
        busy = true;
        message('');
        render();
        try {
            await operation();
        } catch (error) {
            message(errorText(error), true);
        } finally {
            busy = false;
            if (view.isConnected) render();
        }
    }

    function action(text: string, handler: () => void, primary = false): HTMLButtonElement {
        const control = button(text, primary ? 'setup-primary' : 'setup-secondary');
        control.disabled = busy;
        control.addEventListener('click', handler);
        return control;
    }

    function field(label: string, value: string, update: (value: string) => void, placeholder = '', type = 'text'): HTMLLabelElement {
        const wrapper = node('label', 'host-field');
        const input = node('input');
        input.type = type;
        input.value = value;
        input.placeholder = placeholder;
        input.disabled = busy;
        input.addEventListener('input', () => update(input.value));
        wrapper.append(node('span', '', label), input);
        return wrapper;
    }

    function renderEditor(profile: HostProfile): HTMLElement {
        const editor = node('section', 'setup-card host-editor');
        const title = node('h2', '', profile.id ? t('Edit host', 'Sửa host') : t('Add host', 'Thêm host'));
        const kind = node('label', 'host-field');
        const dropdown = node('select');
        for (const value of ['wsl', 'ssh'] as const) {
            const option = node('option', '', kindLabel(value));
            option.value = value;
            dropdown.append(option);
        }
        dropdown.value = profile.kind;
        dropdown.disabled = busy;
        dropdown.addEventListener('change', () => {
            draft = { id: profile.id, kind: dropdown.value as HostKind, name: profile.name, projectPath: profile.projectPath };
            if (draft.kind === 'ssh') draft.port = 22;
            discovered = [];
            render();
        });
        kind.append(node('span', '', t('Connection type', 'Loại kết nối')), dropdown);
        editor.append(title, kind, field(t('Display name', 'Tên hiển thị'), profile.name, value => profile.name = value, 'Development'));
        if (profile.kind === 'wsl') {
            editor.append(field(t('Distribution', 'Bản phân phối'), profile.distribution || '', value => profile.distribution = value, 'Ubuntu'));
            const discover = action(t('Find installed WSL distributions', 'Tìm bản phân phối WSL'), () => void perform(async () => {
                const result = await native!.DiscoverWorkspaceWSL();
                discovered = result.distributions || [];
                switch (result.status) {
                    case 'available': message(discovered.length ? t('Select an installed distribution below.', 'Chọn bản phân phối đã cài bên dưới.') : t('No distributions found.', 'Không tìm thấy bản phân phối.')); break;
                    case 'unsupported': message(t('WSL discovery is only available on Windows.', 'Chỉ phát hiện WSL trên Windows.')); break;
                    default: message(t('WSL is unavailable or could not be queried.', 'Không thể truy vấn WSL.'), true);
                }
            }));
            editor.append(discover);
            if (discovered.length) {
                const choices = node('div', 'host-actions');
                for (const distribution of discovered) {
                    choices.append(action(distribution, () => { profile.distribution = distribution; render(); }));
                }
                editor.append(choices);
            }
        } else {
            editor.append(
                field(t('Host (DNS name or IPv4)', 'Host (tên DNS hoặc IPv4)'), profile.host || '', value => profile.host = value, 'dev.example.com'),
                field(t('SSH user (optional)', 'Người dùng SSH (không bắt buộc)'), profile.user || '', value => profile.user = value, 'developer'),
                field('Port', String(profile.port || 22), value => profile.port = Number(value), '22', 'number'),
                node('p', 'setup-muted', t('Public-key login and an existing trusted host key are required. This check requires a POSIX host; SSH config aliases, proxy commands and passwords are not supported.', 'Cần đăng nhập bằng khóa công khai và host key đã được tin cậy. Kiểm tra này chỉ hỗ trợ host POSIX; không hỗ trợ alias trong SSH config, proxy command hoặc mật khẩu.')),
            );
        }
        editor.append(field(t('Absolute project directory', 'Thư mục dự án tuyệt đối'), profile.projectPath || '', value => profile.projectPath = value, '/home/developer/project'));
        const controls = node('div', 'host-actions');
        controls.append(action(t('Cancel', 'Hủy'), () => { draft = undefined; discovered = []; render(); }));
        controls.append(action(t('Save profile', 'Lưu cấu hình'), () => void perform(async () => {
            const saved = await native!.SaveWorkspaceHost(profile);
            results.delete(saved.id);
            draft = undefined;
            discovered = [];
            hosts = await native!.ListWorkspaceHosts() || [];
            message(t('Profile saved. No connection was made.', 'Đã lưu cấu hình, chưa kết nối.'));
        }), true));
        editor.append(controls);
        return editor;
    }

    function renderHost(host: Host): HTMLElement {
        const row = node('article', 'host-row');
        const details = node('div', 'host-row-details');
        const name = host.kind === 'local' ? t('This computer', 'Máy tính này') : host.name;
        const label = node('span', 'setup-badge', kindLabel(host.kind));
        const heading = node('div', 'host-row-title');
        heading.append(node('strong', '', name), label);
        const location = host.kind === 'local' ? t('Current local projects, agents and terminal', 'Dự án, agent và terminal cục bộ') :
            host.kind === 'wsl' ? host.distribution : `${host.user ? host.user + '@' : ''}${host.host}:${host.port}`;
        details.append(heading, node('small', 'setup-muted', location || ''));
        if (host.projectPath) details.append(node('small', 'host-project-path', host.projectPath));
        const result = results.get(host.id);
        details.append(node('small', 'host-capability', host.canExecute ?
            t('Execution available', 'Có thể chạy tác vụ') :
            result ? probeLabel(result) : t('Saved profile · remote execution unavailable', 'Cấu hình đã lưu · chưa hỗ trợ chạy từ xa')));
        row.append(details);
        if (host.kind === 'local') return row;

        const controls = node('div', 'host-actions');
        const test = action(t('Test path', 'Kiểm tra đường dẫn'), () => void perform(async () => {
            const probe = await native!.TestWorkspaceHost(host.id);
            results.set(host.id, probe);
            message(probeLabel(probe), !probe.reachable);
        }));
        test.disabled = busy || !host.canTest;
        test.title = host.canTest ? t('Explicitly check the saved path only', 'Chỉ kiểm tra đường dẫn đã lưu') :
            t('Required helper is unavailable', 'Thiếu công cụ kết nối');
        controls.append(test, action(t('Edit', 'Sửa'), () => {
            const { canTest: _canTest, canExecute: _canExecute, ...profile } = host;
            draft = profile;
            render();
        }));
        if (removing === host.id) {
            controls.append(action(t('Cancel', 'Hủy'), () => { removing = ''; render(); }));
            controls.append(action(t('Confirm remove', 'Xác nhận xóa'), () => void perform(async () => {
                await native!.DeleteWorkspaceHost(host.id);
                results.delete(host.id);
                removing = '';
                hosts = await native!.ListWorkspaceHosts() || [];
            })));
        } else {
            controls.append(action(t('Remove', 'Xóa'), () => { removing = host.id; render(); }));
        }
        row.append(controls);
        return row;
    }

    function render(): void {
        body.replaceChildren();
        body.append(node('p', 'setup-muted', t('Local is the only executable workspace host in this version. WSL and SSH profiles can be saved and explicitly checked without storing credentials. Testing may start the selected WSL distribution or attempt an SSH public-key connection.', 'Phiên bản này chỉ chạy dự án trên máy cục bộ. Có thể lưu và kiểm tra cấu hình WSL/SSH theo yêu cầu, không lưu thông tin xác thực. Kiểm tra có thể khởi động distro WSL đã chọn hoặc thử kết nối SSH bằng khóa công khai.')));
        if (draft) {
            body.append(renderEditor(draft));
            return;
        }
        const toolbar = node('div', 'host-toolbar');
        toolbar.append(node('h2', '', t('Saved hosts', 'Host đã lưu')), action(t('+ Add host', '+ Thêm host'), () => { removing = ''; draft = emptyProfile(); render(); }, true));
        body.append(toolbar);
        const list = node('section', 'host-list');
        for (const host of hosts) list.append(renderHost(host));
        body.append(list);
        if (busy) body.append(node('p', 'setup-muted', t('Working…', 'Đang xử lý…')));
    }

    void perform(async () => { hosts = await native.ListWorkspaceHosts() || []; });
}
