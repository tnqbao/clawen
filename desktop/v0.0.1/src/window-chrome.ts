import { translate } from './i18n.js';

interface WindowRuntime {
    WindowMinimise(): void;
    WindowToggleMaximise(): void;
    WindowIsMaximised(): Promise<boolean>;
    Quit(): void;
    Environment?(): Promise<{ platform: string }>;
}

interface NativeWindow extends Window {
    runtime?: Partial<WindowRuntime>;
    go?: { main?: { Preview?: { SystemWindowChrome?(): Promise<boolean> } } };
}

const nativeWindow = window as NativeWindow;
const native = nativeWindow.runtime;

function nativeControls(value: Partial<WindowRuntime> | undefined): value is WindowRuntime {
    return !!value && typeof value.WindowMinimise === 'function'
        && typeof value.WindowToggleMaximise === 'function'
        && typeof value.WindowIsMaximised === 'function'
        && typeof value.Quit === 'function';
}

const icons = {
    minimise: 'M5 10h10',
    maximise: 'M5 5h10v10H5z',
    restore: 'M7 5h8v8M5 7h8v8H5z',
    close: 'M5 5l10 10M15 5 5 15',
};

function graphic(path: string): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(svg.namespaceURI, 'path');
    line.setAttribute('d', path);
    svg.append(line);
    return svg;
}

function action(id: string, label: string, path: string, run: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = id;
    button.className = 'window-control';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.append(graphic(path));
    button.addEventListener('click', run);
    return button;
}

function install(runtime: WindowRuntime): void {
    const workspace = document.getElementById('workspace')!;
    const paneWorkspace = document.getElementById('paneWorkspace')!;
    const panels = ['panel-chat', 'panel-office', 'panel-conversations'].map(id => document.getElementById(id)!);
    const chrome = document.createElement('div');
    chrome.id = 'nativeWindowChrome';
    chrome.className = 'native-window-controls';
    chrome.setAttribute('role', 'group');
    chrome.setAttribute('aria-label', translate('window_chrome_window_controls'));

    const grip = document.createElement('div');
    grip.className = 'window-drag-grip';
    grip.title = translate('window_chrome_drag_to_move_window');
    const minimise = action('windowMinimise', translate('window_chrome_minimize_window'), icons.minimise, () => runtime.WindowMinimise());
    const maximise = action('windowMaximise', translate('window_chrome_maximize_window'), icons.maximise, toggleMaximise);
    const close = action('windowClose', translate('window_chrome_close_clawen'), icons.close, () => runtime.Quit());
    close.classList.add('window-control-close');
    chrome.append(grip, minimise, maximise, close);
    grip.addEventListener('dblclick', toggleMaximise);
    document.body.classList.add('native-window-chrome');

    let host: HTMLElement | undefined;
    let pending = false;
    const fallback = document.createElement('div');
    fallback.className = 'native-window-fallback';

    async function updateMaximised(): Promise<void> {
        try {
            const expanded = await runtime.WindowIsMaximised();
            const label = expanded ? translate('window_chrome_restore_window_size') : translate('window_chrome_maximize_window');
            maximise.title = label;
            maximise.setAttribute('aria-label', label);
            maximise.setAttribute('aria-pressed', String(expanded));
            maximise.replaceChildren(graphic(expanded ? icons.restore : icons.maximise));
        } catch {
            // Window manager may be transitioning; a further resize will refresh.
        }
    }

    function toggleMaximise(): void {
        runtime.WindowToggleMaximise();
        window.setTimeout(() => void updateMaximised(), 180);
    }

    function visible(node: HTMLElement): boolean {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
    }

    function rightmostHeader(): HTMLElement | undefined {
        const headers = [...workspace.querySelectorAll<HTMLElement>(
            '#paneWorkspace .pane-tabbar, #panel-office > .panel-header, .provider-settings-topbar',
        )].filter(visible);

        // Both headers usually share the first row. A three-pane workspace
        // may contain a bottom tab strip; window controls always stay at top.
        const top = Math.min(...headers.map(node => node.getBoundingClientRect().top));
        return headers.filter(node => node.getBoundingClientRect().top <= top + 5)
            .sort((left, right) => right.getBoundingClientRect().right - left.getBoundingClientRect().right)[0];
    }

    function mount(): void {
        pending = false;
        const target = rightmostHeader();
        if (!target && !fallback.isConnected) panels[2].prepend(fallback);
        const next = target || fallback;

        if (next !== host) {
            host?.classList.remove('native-window-chrome-host', 'native-window-chrome-compact');
            host = next;
            host.classList.add('native-window-chrome-host');
            host.append(chrome);
        }

        if (target && fallback.isConnected) fallback.remove();
        next.classList.toggle('native-window-chrome-compact', next.clientWidth < 265);
    }

    function scheduleMount(): void {
        if (pending) return;

        pending = true;
        requestAnimationFrame(mount);
    }

    const resize = new ResizeObserver(scheduleMount);
    for (const panel of panels) {
        resize.observe(panel);
        new MutationObserver(scheduleMount).observe(panel, { attributes: true, attributeFilter: ['hidden', 'style'] });
    }
    new MutationObserver(scheduleMount).observe(paneWorkspace, {
        childList: true, attributes: true, attributeFilter: ['data-panes', 'data-direction'],
    });
    window.addEventListener('clawen:settings-visibility', scheduleMount);
    window.addEventListener('resize', () => {
        scheduleMount();
        void updateMaximised();
    });
    window.addEventListener('focus', () => void updateMaximised());

    mount();
    void updateMaximised();
}

async function installNativeChrome(runtime: WindowRuntime): Promise<void> {
    // The native frame policy is authoritative. Older/non-native fixtures
    // retain the existing platform-based fallback.
    const systemChrome = await nativeWindow.go?.main?.Preview?.SystemWindowChrome?.().catch(() => undefined);
    const environment = systemChrome === undefined ? await runtime.Environment?.().catch(() => undefined) : undefined;
    if (systemChrome ?? (environment?.platform === 'windows'
        || (!environment && navigator.platform.startsWith('Win')))) {
        document.body.classList.add('native-system-window-chrome');
        return;
    }

    install(runtime);
}

if (nativeControls(native)) void installNativeChrome(native);

export {};
