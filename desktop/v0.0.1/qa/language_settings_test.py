"""English defaults and persisted bilingual UI in the real workspace shell."""
import functools
import http.server
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from provider_settings_test import MOCK, QuietHandler

ROOT = Path(__file__).resolve().parents[1]


def run():
    server = http.server.HTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=ROOT / 'frontend'))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-gpu', '--renderer-process-limit=1'])
            for width, height in [(1440, 850), (390, 844)]:
                page = browser.new_page(viewport={'width': width, 'height': height})
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.route('**/office/**', lambda route: route.fulfill(status=200, content_type='text/html', body=''))
                page.add_init_script(MOCK + "\nwindow.__providerTestMode='existing';")
                page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')
                page.wait_for_function('providerTest.calls.ready > 0')
                expect(page.locator('html')).to_have_attribute('lang', 'en')
                expect(page.locator('#settingsBottom')).to_have_attribute('aria-label', 'Settings')
                for button_id, label in [('railChat', 'Chat'), ('sidebarToggle', 'Agents'), ('railOffice', 'Office'), ('railTerminal', 'Terminal'), ('themeButton', 'Theme'), ('settingsBottom', 'Settings')]:
                    expect(page.locator(f'#{button_id} .rail-label')).to_have_text(label)
                    expect(page.locator(f'#{button_id} .rail-label')).to_be_visible()
                assert page.evaluate('document.querySelector("#workspace").scrollWidth <= innerWidth')
                draft = page.locator('[data-part=draft]').first
                draft.fill('Bảo muốn giữ nguyên this draft')
                page.locator('#settingsBottom').click()
                settings = page.locator('#providerSettingsPage')
                expect(settings.locator('h1')).to_have_text('General')
                expect(page.locator('#settingsBottom')).to_have_attribute('aria-pressed', 'true')
                expect(page.locator('#railChat')).to_have_attribute('aria-pressed', 'false')
                expect(page.locator('#railOffice')).to_have_attribute('aria-pressed', 'false')
                expect(settings.get_by_label('Language')).to_have_value('en')
                settings.locator('[data-section=appearance]').click()
                expect(settings.locator('[data-layout-settings]')).to_be_visible()
                expect(settings.locator('[data-layout-panel]')).to_have_count(3)
                assert page.locator('#layoutButton, #layoutMenu').count() == 0
                assert page.locator('dialog[open]').count() == 0
                settings.locator('[data-section=general]').click()

                settings.get_by_label('Language').select_option('vi')
                expect(page.locator('html')).to_have_attribute('lang', 'vi', timeout=20000)
                expect(settings.locator('h1')).to_have_text('Tổng quan', timeout=20000)
                expect(settings.get_by_label('Ngôn ngữ')).to_have_value('vi')
                expect(page.locator('#settingsBottom')).to_have_attribute('aria-label', 'Cài đặt')
                settings.locator('[data-section=appearance]').click()
                expect(settings.locator('[data-layout-settings]')).to_contain_text('Văn phòng')
                settings.locator('[data-section=general]').click()

                page.evaluate("document.body.dataset.terminalBusy='true'")
                settings.get_by_label('Ngôn ngữ').select_option('en')
                expect(settings.locator('.setup-notice')).to_contain_text('Đóng phiên terminal')
                expect(settings.get_by_label('Ngôn ngữ')).to_have_value('vi')
                page.evaluate("delete document.body.dataset.terminalBusy")
                settings.get_by_label('Ngôn ngữ').select_option('en')
                expect(page.locator('html')).to_have_attribute('lang', 'en', timeout=20000)
                expect(settings.locator('h1')).to_have_text('General', timeout=20000)
                expect(settings.get_by_label('Language')).to_have_value('en')
                page.locator('#settingsBack').click()
                expect(draft).to_have_value('Bảo muốn giữ nguyên this draft')
                assert page.evaluate("localStorage.getItem('clawen.ui.language.v1')") == 'en'
                assert page.evaluate('providerTest.calls.send') == 0
                assert not errors, errors
                print(f'PASS {width}: default English, Appearance layout, VI/EN reload, guard, unchanged draft', flush=True)
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    run()
