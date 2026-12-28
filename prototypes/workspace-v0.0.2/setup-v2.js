/* Private design fixture: no filesystem, shell process or provider requests. */
(() => {
    'use strict';

    const team = [
        ['black', 'Minh', 'Planner'], ['orange', 'Cam', 'Developer'],
        ['cat4', 'Mướp', 'Reviewer'], ['calico', 'Tam thể', 'Designer'],
        ['cat5', 'Siamese', 'Research'], ['cat6', 'Trắng', 'Assistant']
    ];
    const defaults = [
        { id: 'codex', name: 'Codex', enabled: true, installed: false, executablePath: '', source: 'path' },
        { id: 'claude', name: 'Claude Code', enabled: true, installed: false, executablePath: '', source: 'path' }
    ];
    const sections = ['General', 'Appearance', 'Providers', 'Terminal', 'Host', 'Permissions'];
    const icons = {
        close: 'M6 6l12 12M18 6 6 18', plus: 'M12 5v14M5 12h14',
        arrow: 'M4 12h16m-6-6 6 6-6 6', back: 'M20 12H4m6-6-6 6 6 6',
        terminal: 'M5 6l5 6-5 6m8 0h6', copy: 'M8 8h12v12H8zM4 16V4h12',
        clear: 'M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7',
        expand: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5', minus: 'M5 12h14',
        refresh: 'M20 8a8 8 0 1 0 0 8M20 3v5h-5', folder: 'M3 6h7l2 2h9v12H3z'
    };

    function node(tag, cls = '', label = '') {
        const el = document.createElement(tag);
        el.className = cls;
        el.textContent = label;
        return el;
    }

    function button(label, action, cls = '', symbol = '') {
        const el = node('button', 'cs-btn ' + cls);
        el.type = 'button';
        if (symbol) {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('aria-hidden', 'true');
            const path = document.createElementNS(svg.namespaceURI, 'path');
            path.setAttribute('d', icons[symbol]);
            svg.append(path);
            el.append(svg);
        }

        if (cls.includes('cs-icon')) {
            el.title = label;
            el.setAttribute('aria-label', label);
        } else {
            el.append(document.createTextNode(label));
        }

        el.addEventListener('click', action);
        return el;
    }

    function install(options = {}) {
        let providers = defaults.map(item => ({ ...item }));
        let section = 'Providers', selectedProvider = '', pendingPath = '', pendingEnabled = true;
        let origin = 'workspace', terminalDock, terminalSize = 285, expanded = false;
        let tabs = [], activeTab = '', terminalSequence = 0, shellName = 'bash';

        const getProviders = () => options.getProviders?.() ?? providers;
        const workspace = () => options.getWorkspace?.() || '~/Workspace/Demo Project';

        function saveProvider(item) {
            providers = getProviders().map(provider => provider.id === item.id ? item : provider);
            options.setProviders?.(providers);
        }

        const onboarding = node('dialog', 'cs-onboarding');
        onboarding.id = 'conceptOnboarding';
        onboarding.setAttribute('aria-labelledby', 'cs-welcome-title');

        const settings = node('dialog', 'cs-settings');
        settings.id = 'conceptSettings';
        settings.setAttribute('aria-labelledby', 'cs-settings-title');
        document.body.append(onboarding, settings);

        function finishOnboarding(start) {
            if (onboarding.open) onboarding.close();
            if (settings.open) settings.close();
            options.onDone?.();
            if (start) options.openChat?.();
        }

        function mascot(id, name, role) {
            const item = node('figure', 'cs-mascot');
            const picture = node('picture', 'cs-mascot-picture');
            const still = document.createElement('source');
            still.media = '(prefers-reduced-motion: reduce)';
            still.srcset = 'avatars/' + id + '.png';
            const image = node('img');
            image.alt = name;
            image.src = 'onboarding/' + id + '-action.webp';
            picture.append(still, image);
            item.append(node('figcaption', 'cs-role', role), picture);
            return item;
        }

        function showOnboarding() {
            if (settings.open) settings.close();
            if (onboarding.open) return;

            const top = node('header', 'cs-welcome-top');
            const brand = node('div', 'cs-brand');
            const logo = node('img');
            logo.src = 'icon.png';
            logo.alt = '';
            brand.append(logo, node('span', '', 'Clawen'));
            top.append(brand, button('Bỏ qua', () => finishOnboarding(false), 'cs-quiet'));

            const center = node('div', 'cs-welcome-center');
            const heading = node('h1', '', 'Xin chào, mình là Clawen');
            heading.id = 'cs-welcome-title';
            const row = node('div', 'cs-mascot-row');
            team.forEach(info => row.append(mascot(...info)));
            const actions = node('div', 'cs-welcome-actions');
            actions.append(button('Bắt đầu', () => {
                onboarding.close();
                showSettings('Providers', 'welcome');
            }, 'cs-primary', 'arrow'), button('Khám phá trước', () => finishOnboarding(false), 'cs-quiet'));

            center.append(heading, node('p', 'cs-welcome-sub', 'Đội ngũ AI của bạn, trong một không gian làm việc riêng.'), row, actions);
            onboarding.replaceChildren(top, center, node('footer', 'cs-welcome-foot', 'Không gian làm việc cục bộ · Bản thiết kế V2'));
            onboarding.showModal();
        }

        onboarding.addEventListener('cancel', event => {
            event.preventDefault();
            finishOnboarding(false);
        });

        function closeSettings() {
            settings.close();
            if (origin === 'welcome') showOnboarding();
        }

        settings.addEventListener('cancel', event => { event.preventDefault(); closeSettings(); });

        function showSettings(requested = 'Providers', from = 'workspace') {
            section = sections.find(item => item.toLowerCase() === requested.toLowerCase()) || 'Providers';
            selectedProvider = '';
            origin = from;
            renderSettings();
            if (!settings.open) settings.showModal();
        }

        function settingRow(title, detail, control) {
            const row = node('div', 'cs-setting-row');
            const label = node('div', 'cs-setting-label');
            label.append(node('strong', '', title), node('small', '', detail));
            row.append(label);
            if (control) row.append(control);
            return row;
        }

        function state(provider) {
            if (!provider.enabled) return 'Đã tắt';
            return provider.installed ? 'CLI đã phát hiện' : 'Chưa tìm thấy CLI';
        }

        function editProvider(provider) {
            selectedProvider = provider.id;
            pendingPath = provider.source === 'custom' ? provider.executablePath : '';
            pendingEnabled = provider.enabled;
            renderSettings();
        }

        function renderProviders(body) {
            const selected = getProviders().find(item => item.id === selectedProvider);
            if (selected) return renderProviderEditor(body, selected);

            const toolbar = node('div', 'cs-setting-toolbar');
            const ready = getProviders().filter(p => p.enabled && p.installed).length;
            toolbar.append(node('span', 'cs-muted', ready + ' CLI khả dụng trong bản minh họa'), button('Làm mới', renderSettings, '', 'refresh'));
            const group = node('div', 'cs-settings-group');
            getProviders().forEach(provider => {
                const mark = node('div', 'cs-provider-mark', provider.id === 'codex' ? '⌘' : '✳');
                const info = node('div', 'cs-provider-info');
                const heading = node('div', 'cs-provider-heading');
                heading.append(node('strong', '', provider.name), node('span', 'cs-badge', state(provider)));
                info.append(heading, node('small', '', provider.executablePath || 'Executable chưa được chọn'));
                const row = node('div', 'cs-provider-row');
                row.append(mark, info, button(provider.installed ? 'Cấu hình' : 'Thiết lập', () => editProvider(provider)));
                group.append(row);
            });

            body.append(toolbar, group, node('p', 'cs-help', 'Codex và Claude Code. Phát hiện CLI không có nghĩa là đã đăng nhập. Các đường dẫn chỉ là dữ liệu minh họa; không truy cập tệp thật.'));
        }

        function renderProviderEditor(body, provider) {
            const check = node('input');
            check.type = 'checkbox';
            check.checked = pendingEnabled;
            check.setAttribute('aria-label', 'Bật provider');
            check.addEventListener('change', () => { pendingEnabled = check.checked; });

            const output = node('div', 'cs-path', pendingPath || 'Tự động phát hiện qua PATH');
            const choose = button('Chọn executable', () => {
                pendingPath = '/usr/local/bin/' + provider.id;
                renderSettings();
            }, '', 'folder');
            const reset = button('Dùng PATH', () => { pendingPath = ''; renderSettings(); }, 'cs-quiet');
            const pathActions = node('div', 'cs-inline-actions');
            pathActions.append(choose, reset);
            const pathBox = node('div', 'cs-executable');
            pathBox.append(node('strong', '', 'Executable'), output, pathActions, node('small', 'cs-muted', 'Chọn đường dẫn mẫu — không mở hệ thống tệp.'));

            const save = button('Lưu cấu hình', () => {
                const installed = pendingPath ? true : provider.source === 'path' && provider.installed;
                saveProvider({ ...provider, enabled: pendingEnabled, installed,
                    executablePath: pendingPath || (installed ? provider.executablePath : ''), source: pendingPath ? 'custom' : 'path' });
                selectedProvider = '';
                renderSettings();
            }, 'cs-primary');
            const back = button('Tất cả providers', () => { selectedProvider = ''; renderSettings(); }, 'cs-quiet', 'back');
            const group = node('div', 'cs-settings-group');
            group.append(settingRow('Bật provider', 'Cho phép bot sử dụng CLI này.', check), pathBox);
            const footer = node('div', 'cs-editor-footer');
            footer.append(button('Hủy', () => { selectedProvider = ''; renderSettings(); }, 'cs-quiet'), save);
            body.append(back, node('h2', '', provider.name), group, footer);
        }

        function showMissingProvider(id) {
            showSettings('Providers');
            const provider = getProviders().find(item => item.id === id);
            if (provider) editProvider(provider);
        }
        function renderOther(body) {
            const group = node('div', 'cs-settings-group');
            if (section === 'General') {
                group.append(settingRow('Phiên bản', 'Clawen · Concept V2', node('span', 'cs-badge', 'Prototype')),
                    settingRow('Dữ liệu', 'Phiên minh họa cục bộ, không đồng bộ'),
                    settingRow('Giới thiệu Clawen', 'Xem lại quy trình bắt đầu', button('Onboarding', showOnboarding)));
            } else if (section === 'Appearance') {
                const choices = node('div', 'cs-inline-actions');
                const apply = dark => { document.body.classList.toggle('dark', dark); renderSettings(); };
                choices.append(button('Sáng', () => apply(false), document.body.classList.contains('dark') ? '' : 'cs-selected'),
                    button('Tối', () => apply(true), document.body.classList.contains('dark') ? 'cs-selected' : ''));
                group.append(settingRow('Giao diện', 'Chọn màu nền không gian làm việc', choices));
            } else if (section === 'Terminal') {
                const select = node('select', 'cs-select');
                for (const value of ['bash', 'zsh', 'PowerShell']) {
                    const item = node('option', '', value);
                    item.value = value;
                    item.selected = value === shellName;
                    select.append(item);
                }
                select.setAttribute('aria-label', 'Shell mặc định');
                select.addEventListener('change', () => { shellName = select.value; });
                group.append(settingRow('Shell mặc định', 'Tên shell cho bản xem thử', select),
                    settingRow('Terminal', 'Mở bản minh họa terminal', button('Mở terminal', () => { settings.close(); showTerminal(); }, '', 'terminal')));
            } else {
                const host = section === 'Host';
                group.append(host ? settingRow('Máy tính này', 'Host minh họa · không kết nối', node('span', 'cs-badge', 'Local'))
                    : settingRow('Quyền truy cập', 'Chưa cấp quyền CLI, tệp hay công cụ', node('span', 'cs-badge', 'Không có')));
                const unavailable = button(host ? 'Thêm máy từ xa' : 'Cấu hình quyền', () => {});
                unavailable.disabled = true;
                group.append(settingRow(host ? 'Máy từ xa' : 'Chính sách quyền', 'Dự kiến ở phiên bản sau', unavailable));
            }
            body.append(group);
        }

        function renderSettings() {
            const nav = node('nav', 'cs-settings-nav');
            nav.append(node('h3', '', 'Settings'));
            sections.forEach(name => {
                const control = button(name, () => { section = name; selectedProvider = ''; renderSettings(); },
                    'cs-nav-item' + (section === name ? ' cs-selected' : ''));
                control.setAttribute('aria-current', section === name ? 'page' : 'false');
                nav.append(control);
            });

            const main = node('section', 'cs-settings-main');
            const header = node('header', 'cs-settings-header');
            const heading = node('h1', '', section);
            heading.id = 'cs-settings-title';
            header.append(heading, button('Đóng settings', closeSettings, 'cs-icon', 'close'));
            const body = node('div', 'cs-settings-body');
            const descriptions = {
                General: 'Thông tin ứng dụng và không gian làm việc.',
                Appearance: 'Điều chỉnh cách hiển thị Clawen.',
                Providers: 'Quản lý các CLI AI trên máy tính của bạn.',
                Terminal: 'Tùy chọn terminal trong workspace.',
                Host: 'Nơi bot có thể làm việc.',
                Permissions: 'Phạm vi truy cập cho các hoạt động của bot.'
            };
            body.append(node('p', 'cs-settings-description', descriptions[section]));
            if (section === 'Providers') renderProviders(body);
            else renderOther(body);
            main.append(header, body);

            if (origin === 'welcome') {
                const footer = node('footer', 'cs-settings-footer');
                footer.append(node('span', 'cs-muted', 'Bạn có thể cấu hình sau.'),
                    button('Tiếp tục vào workspace', () => finishOnboarding(true), 'cs-primary', 'arrow'));
                main.append(footer);
            }
            settings.replaceChildren(nav, main);
        }

        function newTerminal() {
            const id = 'terminal-' + (++terminalSequence);
            tabs.push({ id, name: shellName + ' ' + terminalSequence, lines: [
                'Clawen • Terminal concept',
                'Local fixture only — no shell process is running.',
                'Workspace: ' + workspace(), ''
            ] });
            activeTab = id;
            renderTerminal();
        }

        function closeTerminal(id) {
            tabs = tabs.filter(tab => tab.id !== id);
            if (activeTab === id) activeTab = tabs.at(-1)?.id || '';
            if (!tabs.length) hideTerminal();
            renderTerminal();
        }

        function currentTerminal() { return tabs.find(tab => tab.id === activeTab); }

        function copyTerminal() {
            const selection = node('textarea');
            selection.value = currentTerminal()?.lines.join('\n') || '';
            terminalDock.append(selection);
            selection.select();
            try { document.execCommand('copy'); } catch { /* no clipboard permission */ }
            selection.remove();
        }

        function renderTerminal() {
            if (!terminalDock) return;
            const bar = node('header', 'cs-terminal-bar');
            bar.append(node('span', 'cs-terminal-title', 'TERMINAL'),
                node('small', 'cs-terminal-fixture', 'Concept · No shell'), node('span', 'cs-grow'),
                button('Mở shell tab mới', newTerminal, 'cs-icon', 'plus'),
                button('Sao chép transcript', copyTerminal, 'cs-icon', 'copy'),
                button('Xóa màn hình', () => {
                    if (currentTerminal()) currentTerminal().lines = [];
                    renderTerminal();
                }, 'cs-icon', 'clear'),
                button(expanded ? 'Thu nhỏ dock' : 'Phóng to dock', () => {
                    expanded = !expanded;
                    terminalDock.style.height = expanded ? '65vh' : terminalSize + 'px';
                    renderTerminal();
                }, 'cs-icon', expanded ? 'minus' : 'expand'),
                button('Ẩn terminal', hideTerminal, 'cs-icon', 'close'));

            const strip = node('div', 'cs-terminal-tabs');
            tabs.forEach(tab => {
                const group = node('div', 'cs-terminal-tab' + (tab.id === activeTab ? ' cs-active' : ''));
                group.append(button(tab.name, () => { activeTab = tab.id; renderTerminal(); }, 'cs-tab-link', 'terminal'),
                    button('Đóng ' + tab.name, () => closeTerminal(tab.id), 'cs-icon', 'close'));
                strip.append(group);
            });

            const content = node('div', 'cs-terminal-console');
            content.tabIndex = 0;
            const transcript = node('pre', 'cs-terminal-lines', currentTerminal()?.lines.join('\n') || '');
            transcript.setAttribute('aria-live', 'polite');
            const form = node('form', 'cs-terminal-input');
            const prompt = node('span', 'cs-terminal-prompt', String(workspace()).split('/').at(-1) + ' $');
            const input = node('input');
            input.setAttribute('aria-label', 'Terminal input (mock only)');
            input.placeholder = 'Nhập lệnh minh họa…';
            input.spellcheck = false;
            form.append(prompt, input);
            form.addEventListener('submit', event => {
                event.preventDefault();
                const tab = currentTerminal();
                if (!tab || !input.value.trim()) return;
                tab.lines.push('$ ' + input.value, 'Concept: không thực thi lệnh.', '');
                renderTerminal();
                terminalDock.querySelector('input').focus();
            });
            content.append(transcript, form);

            const resize = node('div', 'cs-terminal-resize');
            resize.tabIndex = 0;
            resize.setAttribute('role', 'separator');
            resize.setAttribute('aria-label', 'Thay đổi chiều cao terminal');
            resize.setAttribute('aria-orientation', 'horizontal');
            const adjust = height => {
                expanded = false;
                terminalSize = Math.max(160, Math.min(height, innerHeight * .70));
                terminalDock.style.height = terminalSize + 'px';
            };
            resize.addEventListener('pointerdown', event => {
                const startY = event.clientY;
                const startHeight = terminalDock.offsetHeight;
                resize.setPointerCapture(event.pointerId);
                const move = e => adjust(startHeight + startY - e.clientY);
                resize.addEventListener('pointermove', move);
                resize.addEventListener('pointerup', () => resize.removeEventListener('pointermove', move), { once: true });
            });
            resize.addEventListener('keydown', event => {
                if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                event.preventDefault();
                adjust(terminalSize + (event.key === 'ArrowUp' ? 20 : -20));
            });

            terminalDock.replaceChildren(resize, bar, strip, content);
            content.scrollTop = content.scrollHeight;
        }

        function showTerminal() {
            if (!terminalDock) {
                terminalDock = node('section', 'cs-terminal');
                terminalDock.id = 'conceptTerminal';
                terminalDock.setAttribute('aria-label', 'Terminal concept');
                terminalDock.style.height = terminalSize + 'px';
                (document.querySelector('main') || document.body).append(terminalDock);
            }
            terminalDock.hidden = false;
            if (!tabs.length) newTerminal();
            else renderTerminal();
            terminalDock.querySelector('input')?.focus();
        }

        function hideTerminal() { if (terminalDock) terminalDock.hidden = true; }
        function toggleTerminal() { terminalDock && !terminalDock.hidden ? hideTerminal() : showTerminal(); }

        return { showOnboarding, showSettings, showMissingProvider, showTerminal, hideTerminal, toggleTerminal };
    }

    window.ConceptSetup = { install };
})();
