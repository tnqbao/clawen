"""Actual shell density/compact-layout and semantic tool fixture, no live CLI."""
import functools
import http.server
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import FIXTURE, Handler
from workspace_ux_test import POPULATED, SECOND, LIFECYCLE

ROOT = Path(__file__).resolve().parents[1]
TOOL_HISTORY = """
if (window===window.top) {
  window.go.main.Runtime.ListToolActivity = async id => id==='qa-review' ? [
    {sessionId:id,turnId:'qa-turn',toolId:'tool-3',toolCategory:'command',toolAction:'test',toolStatus:'completed',startedAt:1003000,updatedAt:1009000},
    {sessionId:id,turnId:'qa-turn',toolId:'tool-1',toolCategory:'command',toolAction:'list-files',toolStatus:'completed',startedAt:1000000,updatedAt:1001000},
    {sessionId:id,turnId:'qa-turn',toolId:'tool-2',toolCategory:'command',toolAction:'read-file',toolStatus:'completed',startedAt:1001000,updatedAt:1002000}
  ] : [];
}
"""
def screenshot(page, stem):
    page.screenshot(path=str(ROOT / "qa" / (stem + ".png")))

def assert_bounds(page):
    assert page.evaluate("""() => {
        const workspace=document.querySelector('#workspace');
        const chat=document.querySelector('#panel-chat');
        const send=document.querySelector('.pane-focused [data-action=send]');
        const b=send.getBoundingClientRect();
        return workspace.scrollWidth <= workspace.clientWidth+2 && chat.getBoundingClientRect().right<=window.innerWidth+1 && b.right<=window.innerWidth && b.width>25;
    }"""), "workspace or composer overflow"

def run():
    server = http.server.HTTPServer(("127.0.0.1", 0), functools.partial(Handler,directory=ROOT/"frontend"))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])
            page=browser.new_page(viewport={"width":1440,"height":850})
            page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
            errors=[]
            page.on("pageerror",lambda error:errors.append(str(error)))
            page.route("**/office/**",lambda route: route.fulfill(status=200,content_type="text/html",body=""))
            page.add_init_script("if(window===window.top){" + POPULATED+SECOND+LIFECYCLE+"}\n"+FIXTURE+TOOL_HISTORY)
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            page.wait_for_function("window.__runtimeReady?.ready")
            expect(page.locator(".runtime-code-block")).to_be_visible()
            expect(page.locator(".runtime-tool-summary")).to_contain_text("3 bước")
            page.locator(".runtime-tool-summary").click()
            rows=page.locator(".runtime-tool-row")
            assert [rows.nth(i).locator(".runtime-tool-label").inner_text() for i in range(3)] == ["Liệt kê thư mục","Đọc tệp","Chạy kiểm thử"]
            expect(rows.nth(2).locator(".runtime-tool-duration")).to_have_text("6s")
            dims=page.evaluate("""Object.fromEntries(['.workspace-rail','.conversations','.agent-row','.agent-session-row','.agent-row img','.pane-tabbar'].map(q=>{const element=[...document.querySelectorAll(q)].find(node=>node.getBoundingClientRect().height>0);const r=element.getBoundingClientRect();return[q,[r.width,r.height]]}))""")
            print("density",dims)
            assert dims[".workspace-rail"][0]==66 and dims[".conversations"][0]==244 and dims[".agent-row"][1]==34 and dims[".agent-row img"][0]==24 and dims[".agent-session-row"][1]==28
            assert_bounds(page)
            rail = page.locator('#workspaceRail')
            expect(rail.locator('#railChat .rail-label')).to_have_text('Chat')
            expect(rail.locator('#sidebarToggle .rail-label')).to_have_text('AI agent')
            expect(rail.locator('#railOffice .rail-label')).to_have_text('Văn phòng')
            expect(rail.locator('#railTerminal .rail-label')).to_have_text('Terminal')
            expect(rail.locator('#themeButton .rail-label')).to_have_text('Giao diện')
            expect(rail.locator('#settingsBottom .rail-label')).to_have_text('Cài đặt')
            assert rail.locator('button .rail-label:visible').count() == 6
            expect(rail.locator('#railChat')).to_have_attribute('aria-pressed', 'true')
            expect(rail.locator('#sidebarToggle')).to_have_attribute('aria-pressed', 'true')
            expect(rail.locator('#railOffice')).to_have_attribute('aria-pressed', 'false')
            screenshot(page,"density-light-1440")
            page.locator("#themeButton").click()
            page.set_viewport_size({"width":1100,"height":720})
            assert_bounds(page)
            screenshot(page,"density-dark-1100")
            page.locator('[data-action=split-horizontal]').click()
            page.locator('[data-agent="orange"]').click()
            expect(page.locator(".chat-pane")).to_have_count(2)
            page.set_viewport_size({"width":570,"height":720})
            page.wait_for_function("document.querySelector('#workspace').classList.contains('workspace-compact')")
            expect(page.locator("#panel-conversations")).to_be_hidden()
            expect(page.locator("#panel-office")).to_be_hidden()
            assert_bounds(page)
            expect(page.locator(".chat-pane:visible")).to_have_count(1)
            expect(page.locator(".pane-focused [data-action=next-pane]")).to_be_visible()
            page.locator(".pane-focused [data-action=next-pane]").click()
            expect(page.locator(".pane-focused .runtime-content").first).to_contain_text("Rà soát luồng")
            assert_bounds(page)
            screenshot(page,"density-dark-570")
            page.locator("#sidebarToggle").focus()
            page.keyboard.press("Enter")
            expect(page.locator("#panel-conversations")).to_be_visible()
            expect(rail.locator('#sidebarToggle')).to_have_attribute('aria-pressed', 'true')
            screenshot(page,"density-overlay-570")
            page.keyboard.press("Escape")
            expect(page.locator("#panel-conversations")).to_be_hidden()
            expect(rail.locator('#sidebarToggle')).to_have_attribute('aria-pressed', 'false')
            page.locator("#themeButton").click()
            screenshot(page,"density-light-570")
            page.set_viewport_size({"width":1440,"height":850})
            page.wait_for_function("!document.querySelector('#workspace').classList.contains('workspace-compact')")
            expect(page.locator("#panel-conversations")).to_be_visible()
            expect(page.locator(".chat-pane:visible")).to_have_count(2)
            assert_bounds(page)
            assert not errors,errors
            assert page.evaluate("__testCounters.sends")==0
            browser.close()
        print("PASS dense hierarchy, chronological semantic tools, elapsed, split switching, sidebar overlay, resize restore")
    finally:
        server.shutdown()
        server.server_close()
if __name__=="__main__":
    run()
