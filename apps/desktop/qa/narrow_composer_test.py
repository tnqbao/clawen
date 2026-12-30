"""Empty and split pane geometry, controls, themes and hidden-office arrival."""
import functools
import http.server
import threading
from playwright.sync_api import expect, sync_playwright
from runtime_chat_test import FIXTURE, Handler, click_layout, ROOT

EMPTY = "localStorage.setItem('clawen-test-store', JSON.stringify({sessions:[],messages:{},count:0}));"
LIFECYCLE = "window.addEventListener('clawen:runtime-ready', e => window.__ready=e.detail);"

GEOMETRY = """pane => {
    const box = selector => pane.querySelector(selector).getBoundingClientRect();
    const outer = pane.getBoundingClientRect(), transcript = box('.pane-transcript'), footer = box('.pane-bottom');
    const composer = box('.pane-composer'), welcome = box('.runtime-welcome');
    const controls = ['[data-part=agent-choice]', '[data-part=provider-choice]', '[data-part=workspace-button]', '[data-action=send]'].map(box);
    return {width:outer.width, height:outer.height,
        bottomGap:outer.bottom-footer.bottom, footerInside:footer.top>=transcript.bottom-1,
        composerInside:composer.left>=outer.left && composer.right<=outer.right,
        welcomeInside:welcome.top>=transcript.top && welcome.bottom<=transcript.bottom,
        centered:Math.abs((welcome.top+welcome.bottom)/2-(transcript.top+transcript.bottom)/2)<22,
        controlInside:controls.every(b=>b.left >= composer.left && b.right <= composer.right && b.width>=24),
        oneRow:controls.every(b=>Math.abs(b.top-controls[0].top)<=3),
        noOverlap:controls.every((b,i)=>!i||b.left>=controls[i-1].right-1),
        footerHeight:footer.height
    };
}"""

def check(page, label):
    panes = page.locator('.chat-pane:visible')
    dimensions = []
    for i in range(panes.count()):
        pane = panes.nth(i)
        expect(pane.locator('.runtime-welcome')).to_be_visible()
        g = pane.evaluate(GEOMETRY)
        assert abs(g['bottomGap']) < 2 and g['footerInside'] and g['composerInside'], (label,g)
        assert g['welcomeInside'] and g['centered'], (label,g)
        assert g['controlInside'] and g['oneRow'] and g['noOverlap'], (label,g)
        dimensions.append((round(g['width']),round(g['height']),round(g['footerHeight'])))
        for part in ('agent-choice','provider-choice','workspace-button'):
            selector = pane.locator(f'[data-part={part}]')
            expect(selector).to_be_visible()
            assert selector.get_attribute('title'), (label,part)
    print(label, dimensions, flush=True)


def theme(page, mode):
    page.locator('#settingsBottom').click()
    settings = page.locator('#providerSettingsPage')
    settings.locator('[data-section=appearance]').click()
    settings.locator('.settings-theme').filter(has=page.locator(f'[data-theme="{mode}"]')).click()
    expect(page.locator('html')).to_have_attribute('data-theme', mode)
    page.locator('#settingsBack').click()


def run(base):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=['--no-sandbox','--disable-gpu','--renderer-process-limit=1'])
        page = browser.new_page(viewport={'width':1440,'height':850})
        page.add_init_script("if(window===window.top){"+EMPTY+LIFECYCLE+"}\n"+FIXTURE)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(base, wait_until='domcontentloaded')
        page.wait_for_function('window.__ready?.ready')
        if page.locator('#onboardingDialog[open]').is_visible():
            page.locator('#onboardingSkip').click()
        page.locator('[data-agent=orange]').click()
        expect(page.locator('#panel-office')).to_be_hidden()
        page.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo?.stats().assetsReady", timeout=90000)
        # No fabricated arrival: the hidden native office must reach the actual desk.
        page.wait_for_function("""() => {
            const state = document.querySelector('#officeFrame').contentWindow.clawenDemo.getPresence();
            const agent = state.agents.find(a=>a.id==='orange');
            return state.summon?.id==='orange' && agent?.desired==='ready'
                && ['seatedIdle','typing'].includes(agent.mode);
        }""", timeout=35000)
        page.wait_for_function("!document.querySelector('.pane-focused .pane-status').textContent.includes('returning to the desk')", timeout=5000)
        assert page.evaluate('__testCounters.sends') == 0
        print('PASS actual hidden-office arrival, no unsolicited send', flush=True)

        for mode in ('light','dark','dracula'):
            page.set_viewport_size({'width':1440,'height':850})
            theme(page, mode)
            for width in (1440,1000,570,386,320):
                page.set_viewport_size({'width':width,'height':850})
                page.wait_for_timeout(100)
                check(page, f'{mode}/{width}')
                if width==386:
                    page.screenshot(path=f'/tmp/clawen-narrow-{mode}.png')
                    pane = page.locator('.chat-pane:visible')
                    for part in ('agent-choice','provider-choice'):
                        pane.locator(f'[data-part={part}]').click()
                        popup = pane.locator('.pane-menu[open] .pane-options')
                        expect(popup).to_be_visible()
                        assert popup.evaluate("""el=>{
                            const b=el.getBoundingClientRect(), p=el.closest('.chat-pane').getBoundingClientRect();
                            return b.left>=p.left && b.right<=p.right && b.top>=p.top;
                        }""")
                        page.keyboard.press('Escape')
                    pane.locator('[data-part=workspace-button]').click()
                    expect(pane.locator('[data-part=workspace-label]')).to_have_text('workspace')
        page.set_viewport_size({'width':1440,'height':850})
        click_layout(page, 'split-horizontal')
        expect(page.locator('.chat-pane:visible')).to_have_count(2)
        check(page,'wide split')
        page.set_viewport_size({'width':1000,'height':850})
        page.wait_for_timeout(100)
        check(page,'1000 split')
        page.set_viewport_size({'width':570,'height':850})
        page.wait_for_timeout(100)
        expect(page.locator('.chat-pane:visible')).to_have_count(1)
        check(page,'compact split')
        page.locator('.pane-focused [data-action=next-pane]').click()
        check(page,'compact switched split')
        page.set_viewport_size({'width':386,'height':850})
        pane = page.locator('.pane-focused')
        pane.locator('[data-part=draft]').fill('fast')
        pane.locator('[data-action=send]').click()
        page.wait_for_function('__testCounters.sends===1', timeout=35000)
        expect(pane.locator('.pane-transcript')).to_contain_text('complete')
        assert not errors, errors
        print('PASS compact send uses actual arrival and one backend request', flush=True)
        browser.close()


def main():
    server = http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=ROOT/'frontend'))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        run(f'http://127.0.0.1:{server.server_port}/')
    finally:
        server.shutdown()
        server.server_close()
    print('PASS pane layout, menu bounds, hidden arrival, split switching, all themes')


if __name__ == '__main__':
    main()
