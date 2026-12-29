"""Render real chat shell against redacted mixed history; no live CLI calls."""
import functools
import http.server
from pathlib import Path
import threading
from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import FIXTURE, Handler
from workspace_ux_test import POPULATED, SECOND, LIFECYCLE

ROOT = Path(__file__).resolve().parents[1]
FIXTURE_TOOLS = r"""
if (window === window.top) {
    const step = (i, action, category='tool', status='completed', time=5000) => ({
        sessionId:'qa-review', turnId:'qa-turn', toolId:'tool-'+i, toolCategory:category,
        toolAction:action, toolStatus:status, startedAt:10000+i*6000, updatedAt:10000+i*6000+time
    });
    const previous = window.runtime.EventsOn;
    window.runtime.EventsOn = (name, listener) => {
        if (name === 'clawen:run-event') window.__toolListener = listener;
        return previous(name,listener);
    };
    window.__emitTool = (i, action, category, status) =>
        window.__toolListener({...step(i,action,category,status),kind:'tool',agentId:'cat4'});
    window.go.main.Runtime.ListToolActivity = async id => id==='qa-review' ? [
        ...Array.from({length:9}, (_,i) => step(i+1,'generic')),
        step(10,'generic','tool','failed'),
        step(11,'wait','command'), step(12,'wait','command'),
        step(13,'wait','command','cancelled'),
        step(14,'wait','tool','running'),
        // Raw unrecognized names remain sanitized and never appear.
        step(15,'private-secret','tool')
    ] : [];
}
"""


def verify(page, vi=False):
    tools = page.locator('.runtime-tools')
    expect(tools).to_be_visible()
    expect(tools.locator(':scope > summary')).to_contain_text('15 bước' if vi else '15 steps')
    expect(tools).not_to_have_attribute('open','')
    tools.locator(':scope > summary').click()

    groups = tools.locator('.runtime-repeated-tools')
    expect(groups).to_have_count(2)
    first, second = groups.nth(0), groups.nth(1)
    expect(first.locator('summary .runtime-tool-label')).to_have_text('Công cụ khác' if vi else 'Other tool')
    expect(first.locator('summary .runtime-tool-count')).to_have_text('×9')
    expect(first.locator('summary .runtime-tool-duration')).to_have_text('Tổng 45s' if vi else '45s total')
    expect(second.locator('summary .runtime-tool-label')).to_have_text('Chờ' if vi else 'Wait')
    expect(second.locator('summary .runtime-tool-count')).to_have_text('×2')
    expect(second.locator('summary .runtime-tool-duration')).to_have_text('Tổng 10s' if vi else '10s total')
    expect(tools.locator('.runtime-tool-row:visible')).to_have_count(4)
    for status in ['failed','cancelled','running']:
        expect(tools.locator('.runtime-tool-row[data-tool-status='+status+']:visible')).to_have_count(1)
    assert 'private-secret' not in tools.inner_text()
    assert 'private-secret' not in tools.evaluate("node => node.outerHTML")

    first.locator('summary').focus()
    page.keyboard.press('Enter')
    expect(first).to_have_attribute('open','')
    expect(first.locator('.runtime-tool-row:visible')).to_have_count(9)
    assert first.locator('.runtime-tool-row .runtime-tool-duration').all_inner_texts() == ['5s']*9
    # A real run event triggers a transcript re-render; open subgroup survives.
    page.evaluate("__emitTool(14,'wait','tool','completed')")
    expect(first).to_have_attribute('open','')
    expect(tools.locator('.runtime-tool-row[data-tool-status=running]:visible')).to_have_count(0)
    first.locator('summary').click()
    expect(first).not_to_have_attribute('open','')


def run():
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler,directory=ROOT/'frontend'))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True,args=['--no-sandbox','--disable-gpu','--renderer-process-limit=1'])
            for lang in ['en','vi']:
                page=browser.new_page(viewport={'width':1440,'height':850})
                errors=[]
                page.on('pageerror',lambda error: errors.append(str(error)))
                page.add_init_script("localStorage.setItem('clawen.ui.language.v1',"+repr(lang)+");")
                page.route("**/office/**",lambda route:route.fulfill(status=200,content_type="text/html",body=""))
                page.add_init_script("if(window===window.top){"+POPULATED+SECOND+LIFECYCLE+"}\n"+FIXTURE+FIXTURE_TOOLS)
                page.goto(f'http://127.0.0.1:{server.server_port}/')
                page.wait_for_function("window.__runtimeReady?.ready")
                verify(page, lang=='vi')
                for theme, width in [('light',1440),('dark',570),('dracula',320)]:
                    page.set_viewport_size({'width':width,'height':800})
                    expect(page.locator('html')).to_have_attribute('data-theme',theme)
                    assert page.evaluate("""() => {
                        const summary=document.querySelector('.runtime-tool-group-summary');
                        const pane=document.querySelector('.pane-transcript');
                        const badge=summary.querySelector('.runtime-tool-count');
                        const badgeLineHeight=parseFloat(getComputedStyle(badge).lineHeight);
                        return summary.scrollWidth <= summary.clientWidth+2 && pane.scrollWidth <= pane.clientWidth+2 &&
                            getComputedStyle(badge).whiteSpace==='nowrap' &&
                            (!Number.isFinite(badgeLineHeight) || badge.getBoundingClientRect().height<=badgeLineHeight+2);
                    }"""), f'activity overflow at {theme}/{width}'
                    screenshot=Path('/tmp')/f'clawen-tool-groups-{lang}-{theme}-{width}.png'
                    page.screenshot(path=str(screenshot))
                    print(screenshot)
                    if theme!='dracula':
                        page.locator('#themeButton').click()
                assert not errors,errors
                assert page.evaluate('__testCounters.sends')==0
                page.close()
            browser.close()
        print('PASS grouped history, durations, keyboard details, live rerender, errors, privacy, EN/VI, all themes and compact width')
    finally:
        server.shutdown()
        server.server_close()


if __name__=='__main__':
    run()
