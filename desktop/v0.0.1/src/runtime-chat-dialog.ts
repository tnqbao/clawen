import { errorText, type Provider, type RuntimeBinding } from './runtime-client.js';
import { element } from './runtime-chat-view.js';

type OpenDialog = (title: string, html: string) => void;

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

    element('runtimeProviderNew').addEventListener('click', () => {
        element<HTMLDialogElement>('settingsDialog').close();
        newSession();
    });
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
