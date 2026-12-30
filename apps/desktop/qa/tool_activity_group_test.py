"""Render real chat shell against redacted mixed history; no live CLI calls."""
import functools
import http.server
from pathlib import Path
import threading
from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import FIXTURE, Handler, click_layout
from workspace_ux_test import POPULATED, SECOND, LIFECYCLE

ROOT = Path(__file__).resolve().parents[1]
FIXTURE_TOOLS = r"""
if (window === window.top) {
    const step = (i, action, category='tool', status='completed', time=5000, toolDetails) => ({
        sessionId:'qa-review', turnId:'qa-turn', toolId:'tool-'+i, toolCategory:category,
        toolAction:action, toolStatus:status, toolDetails, startedAt:10000+i*6000, updatedAt:10000+i*6000+time
    });
    const previous = window.runtime.EventsOn;
    window.runtime.EventsOn = (name, listener) => {
        if (name === 'clawen:run-event') window.__toolListener = listener;
        return previous(name,listener);
    };
    window.__emitTool = (i, action, category, status) =>
        window.__toolListener({...step(i,action,category,status),kind:'tool',agentId:'cat4'});
    window.go.main.Runtime.ListToolActivity = async id => id==='qa-review' ? [
        ...Array.from({length:9}, (_,i) => step(i+1,'generic','tool','completed',5000,i < 2 ? {tool:'tool_call',commandOmitted:true,outputOmitted:true} : undefined)),
        step(10,'test','command','failed',5000,{tool:'command_execution',command:'go test ./...',exitCode:1,
            outputBytes:98,outputLines:3,outputPreview:['FAIL [package omitted] 0.1s','FAIL','private-secret'],outputOmitted:true,failure:'exit'}),
        step(11,'wait','command','completed',5000,{tool:'command_execution',command:'sleep 5',exitCode:0,outputBytes:0,outputLines:0}),
        step(12,'wait','command','completed',5000,{tool:'command_execution',command:'Start-Sleep -Seconds 5',exitCode:0,outputBytes:0,outputLines:0}),
        step(13,'wait','command','cancelled'),
        step(14,'wait','tool','running',5000,{tool:'clock.wait',waitSeconds:5,outputOmitted:true}),
        // Raw unrecognized names remain sanitized and never appear.
        step(15,'private-secret','tool','completed',5000,{tool:'tool_call',command:'cat private-secret/.env',outputPreview:['password=sk-protected']})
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
    expect(first.locator(':scope > summary .runtime-tool-label')).to_have_text('Công cụ chưa xác định' if vi else 'Unidentified tool')
    expect(first.locator(':scope > summary .runtime-tool-count')).to_have_text('×9')
    expect(first.locator(':scope > summary .runtime-tool-duration')).to_have_text('Tổng 45s' if vi else '45s total')
    expect(second.locator(':scope > summary .runtime-tool-label')).to_have_text('Chờ' if vi else 'Wait')
    expect(second.locator(':scope > summary .runtime-tool-count')).to_have_text('×2')
    expect(second.locator(':scope > summary .runtime-tool-duration')).to_have_text('Tổng 10s' if vi else '10s total')
    expect(tools.locator('.runtime-tool-row:visible')).to_have_count(4)
    for status in ['failed','cancelled','running']:
        expect(tools.locator('.runtime-tool-row[data-tool-status='+status+']:visible')).to_have_count(1)
    assert 'private-secret' not in tools.inner_text()
    assert 'private-secret' not in tools.evaluate("node => node.outerHTML")

    first.locator(':scope > summary').focus()
    page.keyboard.press('Enter')
    expect(first).to_have_attribute('open','')
    expect(first.locator('.runtime-tool-row:visible')).to_have_count(9)
    assert first.locator('.runtime-tool-row .runtime-tool-duration').all_inner_texts() == ['5s']*9
    expect(first.locator('.runtime-tool-static')).to_have_count(9)
    expect(first.locator('.runtime-tool-detail-body')).to_have_count(0)
    expect(first.locator('.runtime-tool-copy')).to_have_count(0)
    expect(first.locator('.runtime-tool-unavailable')).to_have_count(1)
    expect(first.locator('.runtime-tool-unavailable')).to_contain_text('9 lượt gọi' if vi else '9 calls')
    expect(first.locator('.runtime-tool-row:visible').first).to_contain_text('#1 · ' + ('Công cụ chưa xác định' if vi else 'Unidentified tool'))
    second.locator(':scope > summary').click()
    wait = second.locator('.runtime-tool-detail').first
    wait.locator(':scope > summary').click()
    expect(wait.locator('.runtime-tool-detail-body')).to_contain_text('sleep 5')
    expect(wait.locator('.runtime-tool-detail-body')).to_contain_text('No output returned.' if not vi else 'Không có đầu ra.')
    failed = tools.locator('.runtime-tool-detail').filter(has=page.locator('.runtime-tool-row[data-tool-status=failed]'))
    failed.locator(':scope > summary').click()
    expect(failed.locator('.runtime-tool-output')).to_have_text("FAIL [package omitted] 0.1s\nFAIL")
    expect(failed.locator('.runtime-tool-detail-body')).to_contain_text('go test ./...')
    expect(failed.locator('.runtime-tool-detail-body')).to_contain_text('Mã thoát' if vi else 'Exit code')
    failed.locator('.runtime-tool-copy').click()
    copied = page.evaluate('window.__copiedText')
    assert 'go test ./...' in copied and 'FAIL [package omitted]' in copied
    assert 'private-secret' not in copied and 'sk-protected' not in copied
    expect(page.locator('.runtime-run-progress')).to_contain_text('Đã làm việc' if vi else 'Worked for')
    page.locator('.runtime-response-copy').click()
    assert 'Mình đã rà soát' in page.evaluate('window.__copiedText')
    failed.locator(':scope > summary').scroll_into_view_if_needed()
    # A real run event triggers a transcript re-render; open subgroup and detail survive.
    page.evaluate("__emitTool(14,'wait','tool','completed')")
    expect(first).to_have_attribute('open','')
    expect(wait).to_have_attribute('open','')
    expect(failed).to_have_attribute('open','')
    expect(tools.locator('.runtime-tool-row[data-tool-status=running]:visible')).to_have_count(0)
    first.locator(':scope > summary').click()
    expect(first).not_to_have_attribute('open','')
    second.locator(':scope > summary').click()
    assert 'private-secret' not in tools.evaluate("node => node.outerHTML")
    assert 'sk-protected' not in tools.evaluate("node => node.outerHTML")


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
                page.add_init_script("localStorage.setItem('clawen.ui.language.v1',"+repr(lang)+");"
                    "Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.__copiedText=value;}},configurable:true});")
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
                    screenshot=Path('/tmp')/f'clawen-tool-details-{lang}-{theme}-{width}.png'
                    page.screenshot(path=str(screenshot))
                    print(screenshot)
                    if theme!='dracula':
                        page.locator('#themeButton').click()
                page.set_viewport_size({'width':1440,'height':850})
                click_layout(page,'split-horizontal')
                page.locator('[data-agent="orange"]').click()
                expect(page.locator('.chat-pane')).to_have_count(2)
                expect(page.locator('.runtime-tool-output')).to_have_text("FAIL [package omitted] 0.1s\nFAIL")
                assert not errors,errors
                assert page.evaluate('__testCounters.sends')==0
                page.close()
            browser.close()
        print('PASS grouped and individual details, compact legacy omission, safe output, keyboard, live rerender, errors, privacy, EN/VI, themes, split and compact width')
    finally:
        server.shutdown()
        server.server_close()


if __name__=='__main__':
    run()
