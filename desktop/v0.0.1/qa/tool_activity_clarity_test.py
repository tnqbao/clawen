"""Real browser QA for safe command sequences and compact provider call logs."""
import functools
import http.server
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright
from runtime_chat_test import FIXTURE, Handler
from workspace_ux_test import POPULATED, SECOND, LIFECYCLE

ROOT = Path(__file__).resolve().parents[1]
TOOLS = """
if (window === window.top) {
    const started = Date.now()-16000;
    const step = (id, category, action, status, detail, order) => ({
        sessionId:'qa-review', turnId:'qa-turn', toolId:id, toolCategory:category,
        toolAction:action, toolStatus:status, toolDetails:detail,
        startedAt:started+order*3000, updatedAt:started+order*3000+400
    });
    window.go.main.Runtime.ListToolActivity = async id => id==='qa-review' ? [
        step('call-1','tool','generic','completed',{tool:'exec',outputOmitted:true},1),
        step('search','command','search-code','completed',{tool:'command_execution',
            commandSteps:['cd','rg'],commandOmitted:true,exitCode:0,outputBytes:473,outputLines:23,outputOmitted:true},2),
        step('call-2','tool','generic','completed',{tool:'exec',outputOmitted:true},3),
        step('failed','command','git-status','failed',{tool:'command_execution',
            commandSteps:['cd','git status'],commandOmitted:true,exitCode:1,failure:'exit',
            outputPreview:['Permission denied','password=secret'],outputOmitted:true},4),
        step('live','tool','generic','running',{tool:'exec',outputOmitted:true},5)
    ] : [];
}
"""


def verify(page, language):
    vi = language == 'vi'
    tools = page.locator('.runtime-tools')
    expect(tools).to_be_visible()
    expect(tools.locator(':scope > summary')).to_contain_text('1 lỗi' if vi else '1 failed')
    tools.locator(':scope > summary').click()
    expect(tools.locator('.runtime-tool-row:visible')).to_have_count(3)
    expect(tools.locator('.runtime-tool-row[data-tool-status=failed]:visible')).to_have_count(1)
    expect(tools.locator('.runtime-tool-row[data-tool-status=running]:visible')).to_have_count(1)
    expect(tools.locator('.runtime-tool-command:visible').first).to_have_text('cd · rg')
    failed = tools.locator('.runtime-tool-detail').filter(has=page.locator('.runtime-tool-row[data-tool-status=failed]'))
    failed.locator(':scope > summary').click()
    expect(failed.locator('.runtime-tool-output')).to_have_text('Permission denied')
    expect(failed.locator('.runtime-tool-detail-body')).to_contain_text('cd · git status')
    group = tools.locator('.runtime-repeated-tools')
    expect(group).to_have_count(1)
    expect(group.locator(':scope > summary')).to_contain_text('×2')
    expect(group.locator(':scope > summary')).to_contain_text('Lượt gọi provider' if vi else 'Provider calls')
    group.locator(':scope > summary').click()
    expect(group.locator('.runtime-tool-row:visible')).to_have_count(2)
    group.locator(':scope > summary').click()
    assert 'password=secret' not in tools.evaluate("node => node.outerHTML")
    page.screenshot(path=f'/tmp/clawen-tool-clarity-{language}.png')


def run():
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=ROOT/'frontend'))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-gpu', '--renderer-process-limit=1'])
            for language in ('en', 'vi'):
                page = browser.new_page(viewport={'width': 1440, 'height': 850})
                page.add_init_script("localStorage.setItem('clawen.ui.language.v1'," + repr(language) + ");")
                page.route("**/office/**", lambda route: route.fulfill(status=200, content_type="text/html", body=""))
                page.add_init_script("if(window===window.top){" + POPULATED + SECOND + LIFECYCLE + "}\n" + FIXTURE + TOOLS)
                page.goto(f'http://127.0.0.1:{server.server_port}/')
                page.wait_for_function("window.__runtimeReady?.ready")
                verify(page, language)
                assert page.evaluate('__testCounters.sends') == 0
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print('PASS: EN/VI compact actual tool timeline, sanitized command sequences, visible failures and active calls')


if __name__ == '__main__':
    run()
