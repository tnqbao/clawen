"""Keep simultaneous workspace toggles quiet, legible and keyboard-operable."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from runtime_chat_test import FIXTURE, Handler, ROOT
from theme_terminal_test import TERMINAL

PALETTE = """node => {
    const ctx = document.createElement('canvas').getContext('2d');
    function rgb(css) {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    }
    function luminance(rgb) {
        const [r, g, b] = rgb.map(value => {
            const s = value / 255;
            return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
        });
        return r * .2126 + g * .7152 + b * .0722;
    }
    function contrast(a, b) {
        const levels = [luminance(a), luminance(b)].sort((x, y) => x - y);
        return (levels[1] + .05) / (levels[0] + .05);
    }
    const rail = rgb(getComputedStyle(node.closest('.workspace-rail')).backgroundColor);
    const style = getComputedStyle(node);
    const indicator = getComputedStyle(node, '::before');
    const transparent = style.backgroundColor === 'rgba(0, 0, 0, 0)';
    const background = transparent ? rail : rgb(style.backgroundColor);
    return {
        tint: Math.max(...background.map((channel, i) => Math.abs(channel - rail[i]))),
        label: contrast(rgb(style.color), background),
        indicator: indicator.content === 'none' ? 0 : contrast(rgb(indicator.backgroundColor), background),
        focus: style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2,
        transparent,
    };
}"""


def run(base):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-gpu', '--renderer-process-limit=1'])
        page = browser.new_page(viewport={'width': 1440, 'height': 850})
        page.route('**/office/**', lambda route: route.fulfill(status=200, content_type='text/html', body=''))
        page.add_init_script("window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);" + FIXTURE + TERMINAL)
        page.goto(base)
        page.wait_for_function('window.__ready?.ready')
        rail = page.locator('#workspaceRail')
        terminal = rail.locator('#railTerminal')
        terminal.click()
        expect(terminal).to_have_attribute('aria-pressed', 'true')

        for mode in ('light', 'dark', 'dracula'):
            page.locator('#settingsBottom').click()
            settings = page.locator('#providerSettingsPage')
            settings.locator('[data-section=appearance]').click()
            settings.locator('.settings-theme').filter(has=page.locator(f'[data-theme="{mode}"]')).click()
            expect(page.locator('html')).to_have_attribute('data-theme', mode)
            page.locator('#settingsBack').click()
            page.mouse.move(720, 120)

            for id in ('railChat', 'sidebarToggle', 'railTerminal'):
                button = rail.locator(f'#{id}')
                expect(button).to_have_attribute('aria-pressed', 'true')
                colors = button.evaluate(PALETTE)
                assert 1 <= colors['tint'] <= 12, (mode, id, colors)
                assert colors['label'] >= 4.5 and colors['indicator'] >= 3, (mode, id, colors)

            office = rail.locator('#railOffice')
            expect(office).to_have_attribute('aria-pressed', 'false')
            inactive = office.evaluate(PALETTE)
            assert inactive['transparent'] and inactive['label'] >= 4.5, (mode, inactive)
            office.hover()
            hover = office.evaluate(PALETTE)
            assert 1 <= hover['tint'] <= 20 and hover['label'] >= 4.5, (mode, hover)
            page.mouse.move(720, 120)

            # Tab onto the panel toggle; Enter operates the actual workspace.
            rail.locator('#railChat').focus()
            page.keyboard.press('Tab')
            sidebar = rail.locator('#sidebarToggle')
            expect(sidebar).to_be_focused()
            assert sidebar.evaluate(PALETTE)['focus'], (mode, 'keyboard focus')
            page.keyboard.press('Enter')
            expect(sidebar).to_have_attribute('aria-pressed', 'false')
            expect(page.locator('#panel-conversations')).to_be_hidden()
            page.keyboard.press('Enter')
            expect(sidebar).to_have_attribute('aria-pressed', 'true')
            expect(page.locator('#panel-conversations')).to_be_visible()

        browser.close()


def main():
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=ROOT / 'frontend'))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        run(f'http://127.0.0.1:{server.server_port}/')
    finally:
        server.shutdown()
        server.server_close()
    print('PASS quiet rail toggles, contrast, hover and keyboard focus in light/dark/Dracula')


if __name__ == '__main__':
    main()
