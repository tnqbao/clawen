import { errorText, type AgentIdentity, type ChatSession, type Provider, type RuntimeBinding } from './runtime-client.js';
import { element } from './runtime-chat-view.js';

type OpenDialog = (title: string, html: string) => void;

export async function newSessionDialog(
    binding: RuntimeBinding,
    agent: AgentIdentity,
    openDialog: OpenDialog,
    providersChanged: (providers: Provider[]) => void,
    created: (session: ChatSession) => void,
): Promise<void> {
    openDialog('Hội thoại mới · ' + agent.name, `
        <form id="runtimeSessionForm" class="runtime-form">
            <p>Chọn CLI đã cài và đăng nhập trên máy. Clawen không cài đặt hoặc lưu khóa API.</p>
            <label>Provider
                <select id="runtimeProvider" required></select>
            </label>
            <label>Tên hội thoại
                <input id="runtimeTitle" maxlength="120" placeholder="Hội thoại mới">
            </label>
            <div class="runtime-path">
                <span id="runtimePickedPath">Chưa chọn thư mục</span>
                <button type="button" id="runtimePick">Chọn thư mục</button>
            </div>
            <p id="runtimeFormError" class="runtime-error" role="alert" hidden></p>
            <button class="runtime-primary" type="submit" id="runtimeCreate" disabled>Tạo hội thoại</button>
        </form>
    `);

    const form = element<HTMLFormElement>('runtimeSessionForm');
    const provider = element<HTMLSelectElement>('runtimeProvider');
    const title = element<HTMLInputElement>('runtimeTitle');
    const create = element<HTMLButtonElement>('runtimeCreate');
    const pick = element<HTMLButtonElement>('runtimePick');
    const path = element('runtimePickedPath');
    const error = element('runtimeFormError');
    let workspace = '';
    let busy = true;
    let providers: Provider[] = [];

    const report = (message: string) => {
        error.textContent = message;
        error.hidden = !message;
    };

    const update = () => {
        create.disabled = busy || !workspace || !providers.some(
            item => item.installed && item.id === provider.value,
        );
        pick.disabled = busy;
    };

    provider.addEventListener('change', update);

    pick.addEventListener('click', async () => {
        busy = true;
        update();
        report('');

        try {
            const picked = await binding.PickWorkspace();

            if (picked) {
                workspace = picked;
                path.textContent = picked;
                path.title = picked;
            }
        } catch (failure) {
            report(errorText(failure));
        } finally {
            busy = false;
            update();
        }
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (create.disabled) return;

        busy = true;
        update();
        report('');

        try {
            const session = await binding.CreateSession({
                agentId: agent.id,
                provider: provider.value,
                workingDir: workspace,
                title: title.value.trim(),
            });

            if (form.isConnected) element<HTMLDialogElement>('settingsDialog').close();

            created(session);
        } catch (failure) {
            report(errorText(failure));
        } finally {
            busy = false;
            update();
        }
    });

    try {
        providers = await binding.ListProviders() ?? [];
        providersChanged(providers);
        provider.replaceChildren(new Option('Chọn provider', ''));

        for (const item of providers) {
            const option = new Option(item.name + (item.installed ? '' : ' · Chưa cài'), item.id);
            option.disabled = !item.installed;
            provider.append(option);
        }

        if (!providers.some(item => item.installed)) report('Chưa phát hiện CLI nào đã cài.');
    } catch (failure) {
        report(errorText(failure));
    } finally {
        busy = false;
        update();
    }
}

export async function providerDialog(
    binding: RuntimeBinding,
    openDialog: OpenDialog,
    newSession: () => void,
    providersChanged: (providers: Provider[]) => void,
): Promise<void> {
    openDialog('Provider AI', `
        <p>Clawen chạy CLI đã cài trên máy. Đăng nhập trong terminal của provider nếu cần.</p>
        <div id="runtimeProviderList">Đang kiểm tra…</div>
        <button class="runtime-primary" id="runtimeProviderNew">Tạo hội thoại mới</button>
    `);

    element('runtimeProviderNew').addEventListener('click', newSession);
    const list = element('runtimeProviderList');

    try {
        const providers = await binding.ListProviders() ?? [];
        providersChanged(providers);
        list.replaceChildren();

        for (const provider of providers) {
            const row = document.createElement('div');
            row.className = 'mock-provider';
            const name = document.createElement('b');
            const status = document.createElement('span');

            name.textContent = provider.name;
            status.textContent = provider.installed ? 'Đã cài CLI' : 'Chưa cài CLI';
            row.append(name, status);
            list.append(row);
        }

        if (!providers.length) list.textContent = 'Không có provider khả dụng.';
    } catch (error) {
        list.textContent = errorText(error);
    }
}
