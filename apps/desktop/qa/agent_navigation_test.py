"""Actual native shell with local-only Wails fixture, not a provider call."""
import functools
import http.server
import threading
from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import ROOT, FIXTURE, Handler

def open_page(browser, server, empty=False):
    page = browser.new_page(viewport={"width":1440,"height":850})
    page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    script = "window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);" + FIXTURE
    if empty:
        script += "if(window===window.top){window.go.main.Runtime.ListAgents=async()=>[];window.go.main.Runtime.ListSessions=async()=>[]}"
    page.add_init_script(script)
    page.goto(f"http://127.0.0.1:{server.server_port}/")
    page.wait_for_function("window.__ready?.ready")
    if page.locator("#onboardingDialog[open]").is_visible():
        page.locator("#onboardingSkip").click()
    return page,errors

def run():
    server = http.server.HTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=ROOT/"frontend"))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True,args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])
            page, errors = open_page(browser,server)
            expect(page.locator(".agent-row")).to_have_count(6)
            expect(page.locator('[data-agent="cat4"]')).to_be_visible()
            page.locator('[data-agent="cat4"]').click()
            draft = page.locator(".pane-focused .pane-draft")
            draft.fill("Bản nháp của Mướp")
            expect(page.locator('[data-agent-group="cat4"] [data-draft-tab]')).to_contain_text("Bản nháp của Mướp")
            expect(page.locator('[data-agent-group="cat4"] [data-draft-tab]')).to_be_visible()
            page.screenshot(path=str(ROOT/"qa/refinement-draft-light.png"))
            page.locator('[data-agent="orange"]').click()
            page.locator('[data-agent="cat4"]').click()
            assert draft.input_value()=="Bản nháp của Mướp"
            expect(page.locator('[data-agent-group="cat4"] [data-draft-tab]')).to_have_count(1)
            page.locator('[data-new-agent-chat="cat4"]').click()
            expect(page.locator('[data-agent-group="cat4"] [data-draft-tab]')).to_have_count(2)
            page.locator('[data-agent-group="cat4"] [data-draft-tab]').filter(has_text="Bản nháp của Mướp").click()
            assert draft.input_value()=="Bản nháp của Mướp"
            page.locator('[data-agent-toggle="cat4"]').click()
            expect(page.locator('[data-agent-group="cat4"] .agent-session-list')).to_be_hidden()
            page.locator('[data-agent-toggle="cat4"]').click()
            expect(page.locator('[data-agent-group="cat4"] .agent-session-list')).to_be_visible()
            page.locator("#themeButton").click()
            page.screenshot(path=str(ROOT/"qa/refinement-draft-dark.png"))
            page.set_viewport_size({"width":1000,"height":650})
            expect(page.locator(".pane-focused [data-action=send]")).to_be_visible()
            page.screenshot(path=str(ROOT/"qa/refinement-compact.png"))
            assert page.evaluate("__testCounters.sends")==0
            # Personal chat sends without a folder picker and promotes the draft into history.
            expect(page.locator(".pane-focused [data-action=send]")).to_be_enabled()
            expect(page.locator(".pane-focused [data-part=workspace-label]")).to_have_text("Cá nhân")
            page.locator(".pane-focused [data-action=send]").click()
            expect(page.locator(".pane-focused .pane-transcript")).to_contain_text("Bản nháp của Mướp")
            page.wait_for_function("__testCounters.sends === 1", timeout=20000)
            assert page.evaluate("__testCounters.picks")==0
            expect(page.locator('[data-agent-group="cat4"] [data-session]').filter(has_text="Bản nháp của Mướp")).to_be_visible()
            assert not errors,errors
            page.close()
            empty,errors = open_page(browser,server,True)
            expect(empty.locator(".sidebar-create-agent")).to_be_visible()
            expect(empty.locator(".welcome-action")).to_be_visible()
            empty.screenshot(path=str(ROOT/"qa/refinement-empty.png"))
            empty.locator(".welcome-action").click()
            expect(empty.get_by_role("heading", name="AI agents")).to_be_visible()
            settings = empty.locator(".roster-list")
            expect(settings.get_by_role("button", name="Tạo AI agent", exact=True)).to_be_visible()
            expect(empty.locator("dialog[open]")).to_have_count(0)
            assert empty.evaluate("__testCounters.sends")==0
            assert not errors,errors
            browser.close()
        print("PASS roster zero sessions, draft navigation/restore, new chat, fold, empty CTA, light/dark/compact")
    finally:
        server.shutdown()
        server.server_close()

if __name__=="__main__":
    run()
