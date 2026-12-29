"""Exercise the six native restroom phone variants using the real demo renderer."""
import functools
import hashlib
import http.server
import json
from pathlib import Path
import threading
from playwright.sync_api import sync_playwright
from office_v4_test import QuietHandler, wait_for_mode, FRONTEND, API

CATS = FRONTEND / 'office' / 'cats'
SKINS = ('black', 'orange', 'calico', 'cat4', 'cat5', 'cat6')
OUTPUT = Path('/tmp/clawen-toilet-phone-qa')


def main():
    manifest = json.loads((CATS / 'manifest.json').read_text())
    phone = manifest['clips']['toiletPhone']
    assert phone['root'] == manifest['clips']['toilet']['root']
    assert phone['seatAnchor'] == manifest['clips']['toilet']['seatAnchor']
    for skin in SKINS:
        item = manifest['skins'][skin]['sheets']['toiletPhone']
        assert hashlib.sha256((CATS / item['file']).read_bytes()).hexdigest() == item['sha256']

    OUTPUT.mkdir(exist_ok=True)
    handler = functools.partial(QuietHandler, directory=FRONTEND)
    with http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True, args=['--no-sandbox'])
            page = browser.new_page(viewport={'width': 1440, 'height': 850})
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.add_init_script('''window.phoneDraws = new Set();
              const draw = CanvasRenderingContext2D.prototype.drawImage;
              CanvasRenderingContext2D.prototype.drawImage = function(image, ...args) {
                if (image.src?.includes('-toiletPhone.webp')) window.phoneDraws.add(image.src);
                return draw.call(this, image, ...args);
              };''')
            page.goto(f'http://127.0.0.1:{server.server_port}/office/index.html', wait_until='domcontentloaded')
            page.wait_for_function(API + '?.stats().assetsReady', timeout=90000)
            for skin in SKINS:
                page.evaluate(API + '.reset()')
                page.evaluate("const speed = document.querySelector('#speed'); speed.value = '2'; speed.dispatchEvent(new Event('change'))")
                page.evaluate(f"{API}.select('{skin}'); {API}.toZone('toilet')")
                seated = wait_for_mode(page, skin, 'toilet')
                assert seated['toiletPhone'] and abs(seated['x'] - 170.8) < 0.1 and abs(seated['y'] - 840.6) < 0.1
                page.wait_for_function(f"[...window.phoneDraws].some(src => src.includes('{skin}-toiletPhone.webp'))")
                page.wait_for_function(f"{API}.getState().find(actor => actor.id === '{skin}').t > 1400")
                page.screenshot(path=str(OUTPUT / f'{skin}.png'))
                page.evaluate(API + '.goHome()')
                assert wait_for_mode(page, skin, 'toiletRise', timeout=5)
                assert wait_for_mode(page, skin, 'typing')['desk'] == seated['home']
                print(skin, 'PASS actual phone draw, unchanged seat, interrupt and return', flush=True)

            # Alternate the very next visit without adding another menu item.
            page.evaluate(API + ".toZone('toilet')")
            assert not wait_for_mode(page, 'cat6', 'toilet')['toiletPhone']
            assert not errors, errors
            browser.close()
            print('PASS all six skins and alternate idle visit', flush=True)
        server.shutdown()


if __name__ == '__main__':
    main()
