"""Exercise real Settings routes, without using live provider or account data."""
import functools
import http.server
import threading
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from provider_settings_test import MOCK, QuietHandler

ROOT = Path(__file__).resolve().parents[1]


def run():
    server = http.server.HTTPServer(
        ('127.0.0.1', 0), functools.partial(QuietHandler, directory=ROOT / 'frontend')
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-gpu', '--renderer-process-limit=1'])
            for width, height in [(1440, 850), (960, 700), (390, 844)]:
                page = browser.new_page(viewport={'width': width, 'height': height})
                page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.route('**/office/**', lambda route: route.fulfill(status=200, content_type='text/html', body=''))
                page.add_init_script(MOCK + "\nwindow.__providerTestMode='existing';")
                page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')
                page.wait_for_function('providerTest.calls.ready > 0')
                draft = page.locator('[data-part=draft]').first
                draft.fill('Preserve this draft')
                page.locator('#settingsBottom').click()
                settings = page.locator('#providerSettingsPage')
                expect(settings).to_be_visible()
                expect(settings.locator('h1')).to_have_text('Tổng quan')
                expect(page.locator('#panel-chat')).not_to_be_visible()
                assert settings.evaluate('el=>el.tagName') == 'SECTION'
                assert page.locator('dialog[open]').count() == 0
                assert settings.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
                settings.get_by_label('Tìm cài đặt').fill('provider')
                expect(settings.locator('[data-section=providers]')).to_be_visible()
                expect(settings.locator('[data-section=appearance]')).not_to_be_visible()
                settings.locator('[data-section=providers]').click()
                expect(settings.locator('.provider-card')).to_have_count(2)
                settings.get_by_label('Tìm cài đặt').fill('')
                settings.locator('[data-section=agents]').click()
                expect(settings.locator('.roster-inline')).to_be_visible()
                expect(settings.locator('.roster-inline')).to_contain_text('Minh')
                assert page.locator('dialog[open]').count() == 0
                settings.locator('[data-section=projects]').click()
                expect(settings.locator('.roster-inline')).to_be_visible()
                expect(settings.locator('.roster-inline')).to_contain_text('Tạo dự án')
                settings.locator('[data-section=appearance]').click()
                settings.get_by_role('button', name='Tối', exact=True).click()
                assert page.locator('body.dark').count() == 1
                settings.locator('[data-section=general]').click()
                page.screenshot(path=str(ROOT / f'qa/settings-page-dark-{width}.png'))
                settings.locator('[data-section=providers]').click()
                expect(settings.locator('.provider-card')).to_have_count(2)
                page.screenshot(path=str(ROOT / f'qa/settings-providers-dark-{width}.png'))
                page.locator('#settingsBack').click()
                expect(settings).not_to_be_visible()
                expect(draft).to_have_value('Preserve this draft')
                page.evaluate("dispatchEvent(new CustomEvent('clawen:manage-agents'))")
                expect(settings).to_be_visible()
                expect(settings.locator('[data-section=agents]')).to_have_attribute('aria-current', 'page')
                expect(settings.locator('.roster-inline')).to_be_visible()
                assert page.locator('dialog[open]').count() == 0
                page.evaluate("dispatchEvent(new CustomEvent('clawen:manage-projects'))")
                expect(settings.locator('[data-section=projects]')).to_have_attribute('aria-current', 'page')
                assert page.locator('dialog[open]').count() == 0
                page.locator('#settingsBack').click()
                assert page.evaluate('providerTest.calls.send') == 0
                assert not errors, errors
                print(f'PASS Settings {width}: in-app route, search, roster, providers, theme, draft restoration', flush=True)
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    run()
