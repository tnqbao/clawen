"""Exercise real permissions control and direct agent settings."""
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
            for language in ('en', 'vi'):
                def label(en, vi):
                    return vi if language == 'vi' else en

                for theme in ('light', 'dark', 'dracula'):
                    personal = theme != 'light'
                    provider = 'claude' if theme == 'dracula' else 'codex'
                    fixture = FIXTURE
                    if personal:
                        fixture = fixture.replace("workingDir:'/fixture/workspace',", "workingDir:'',personal:true,")
                    if provider == 'claude':
                        fixture = fixture.replace("provider:'codex'", "provider:'claude'")

                    page = browser.new_page(viewport={'width': 570 if personal else 1440, 'height': 850})
                    page.add_init_script(
                        f"if(window===window.top){{localStorage.setItem('clawen.ui.language.v1',{language!r});"
                        f"localStorage.setItem('clawen.ui.theme',{theme!r});}}"
                        "window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"
                        + fixture
                    )
                    errors = []
                    page.on('pageerror', lambda error: errors.append(str(error)))
                    page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')
                    page.wait_for_function('window.__ready?.ready')
                    pane = page.locator('.chat-pane.pane-focused')
                    control = pane.locator('.pane-permission')
                    details = pane.locator('.permission-options')
                    expect(control).to_have_text(label('Read-only', 'Chỉ đọc'))
                    expect(details).not_to_be_visible()
                    control.click()
                    expect(details).to_be_visible()
                    expect(details.locator('[data-agent]')).to_have_count(0)
                    expect(details).to_contain_text(label('Direct writes are blocked. Where supported, reviewed project changes are applied only in Tasks after explicit approval.', 'Ghi trực tiếp bị chặn. Nếu nền tảng hỗ trợ, thay đổi dự án có duyệt chỉ được áp dụng trong Tác vụ sau khi phê duyệt rõ ràng.'))
                    if personal:
                        expect(details).to_contain_text(label('Personal chat uses a private app folder, not a project.', 'Hội thoại cá nhân dùng thư mục riêng của ứng dụng, không phải dự án.'))
                    else:
                        expect(details).to_contain_text(label('Uses the selected working directory.', 'Sử dụng thư mục làm việc đã chọn.'))
                    if provider == 'claude':
                        expect(details).to_contain_text(label('File edits and shell commands are disabled.', 'Không được sửa tệp hoặc chạy lệnh shell.'))
                    else:
                        expect(details).to_contain_text(label('File edits are blocked.', 'Không được sửa tệp.'))

                    box = details.bounding_box()
                    assert box and box['x'] >= 0 and box['y'] >= 0
                    assert box['x'] + box['width'] <= page.viewport_size['width'] + 1
                    expect(page.locator('html')).to_have_attribute('data-theme', theme)
                    control.press('Escape')
                    expect(details).not_to_be_visible()
                    control.click()
                    settings = details.get_by_role('button', name=label('Agent settings', 'Cài đặt agent'))
                    agent_id = settings.get_attribute('data-permission-agent')
                    agent_name = page.evaluate(
                        'async id => (await window.go.main.Runtime.ListAgents()).find(agent => agent.id === id).name',
                        agent_id,
                    )
                    settings.click()
                    editor = page.locator('#providerSettingsPage .roster-agent-editor')
                    expect(editor).to_be_visible()
                    expect(editor.get_by_role('textbox', name=label('AI agent name', 'Tên AI agent'))).to_have_value(agent_name)
                    expect(editor.locator('.roster-policy')).to_contain_text(label('Read-only access', 'Quyền chỉ đọc'))
                    expect(editor.locator('.roster-policy')).to_contain_text(label('Direct writes are blocked. Where supported, reviewed project changes are applied only in Tasks after explicit approval.', 'Ghi trực tiếp bị chặn. Nếu nền tảng hỗ trợ, thay đổi dự án có duyệt chỉ được áp dụng trong Tác vụ sau khi phê duyệt rõ ràng.'))
                    assert not errors, errors
                    page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print('PASS: permission control, personal/project scope, provider capabilities, direct agent settings, all themes and locales.')


if __name__ == '__main__':
    run()
