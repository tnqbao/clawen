"""Check English default and Vietnamese chat rendering with the Wails fixture."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright
from runtime_chat_test import FIXTURE, Handler, ROOT


def run():
    server = http.server.HTTPServer(
        ('127.0.0.1', 0), functools.partial(Handler, directory=ROOT / 'frontend')
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-gpu'])
            for language, new_chat, prompt, read_only, tool_label, status, worked in [
                ('en', 'New chat', 'Enter a request for the agent…', 'Read-only', 'Read file', 'Completed', 'Worked for 0s'),
                ('vi', 'Hội thoại mới', 'Nhập yêu cầu cho agent…', 'Chỉ đọc', 'Đọc tệp', 'Hoàn thành', 'Đã làm việc 0s'),
            ]:
                page = browser.new_page(viewport={'width': 1440, 'height': 850})
                page.add_init_script(
                    "if (window === window.top && " + repr(language) + " === 'vi') "
                    "localStorage.setItem('clawen.ui.language.v1','vi');"
                    "window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"
                    + FIXTURE
                )
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')
                page.wait_for_function('window.__ready?.ready')
                session = page.locator('[data-session=minh-1]')
                if not session.is_visible():
                    page.locator('[data-agent-toggle=black]').click()
                session.click()
                current = page.locator('.pane-focused')
                expect(current.locator('[data-action=new-tab]')).to_have_attribute('aria-label', new_chat)
                expect(current.locator('[data-part=draft]')).to_have_attribute('placeholder', prompt)
                expect(current.locator('.pane-permission')).to_have_text(read_only)
                expect(current.locator('.pane-transcript')).to_contain_text('Historical answer')
                expect(current.locator('.pane-transcript')).to_contain_text(worked)
                expect(current.locator('[data-part=heading]')).to_have_text('Lịch sử Minh')

                labels = page.evaluate("""async () => {
                    const { toolActionLabel, officeToolDisplay, localizeActivityLabel } = await import('/tool-display.js');
                    const { officeRoster } = await import('/runtime-roster.js');
                    const { normalizeRoster } = await import('/office/runtime-presence.js');
                    const { statusLabel } = await import('/runtime-chat-view.js');
                    const { errorText } = await import('/runtime-client.js');
                    return [toolActionLabel('read-file','file'), statusLabel('completed'),
                        errorText('agent runtime is closed'), errorText('Raw provider text'),
                        officeToolDisplay('read-file','command'), localizeActivityLabel('Đọc tệp'),
                        normalizeRoster(officeRoster([{id:'fixture',name:'Fixture',avatar:'black',role:''}],
                            new Map(), new Set(['fixture'])))[0].activityLabel];
                }""")
                assert labels[:2] == [tool_label, status]
                assert labels[2] == ('agent runtime is closed' if language == 'en' else 'Runtime agent đã đóng.')
                assert labels[3] == 'Raw provider text'
                assert labels[4] == {'label': 'Đọc tệp', 'screen': 'work-file'}
                assert labels[5] == tool_label
                assert labels[6] == 'Đang xử lý yêu cầu'
                guard = page.evaluate("""async () => {
                    const { RuntimeChat } = await import('/runtime-chat.js');
                    const chat = new RuntimeChat({}, [], { summon() {} });
                    const initial = chat.canChangeLanguage();
                    chat.initialized = true;
                    const idle = chat.canChangeLanguage();
                    chat.queuedPrompts.set('draft', {});
                    const queued = chat.canChangeLanguage();
                    chat.queuedPrompts.clear();
                    chat.sessions.set('running', { status: 'running' });
                    const working = chat.canChangeLanguage();
                    chat.sessions.clear();
                    chat.loading.add('history');
                    const loading = chat.canChangeLanguage();
                    return [initial, idle, queued, working, loading];
                }""")
                assert guard == [False, True, False, False, False]
                assert not errors, errors
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print('PASS: English default, Vietnamese dynamic chat labels, names and message content retained.')


if __name__ == '__main__':
    run()
