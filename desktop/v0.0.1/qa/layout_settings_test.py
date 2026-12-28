"""Actual Settings Appearance is the only layout editor; local fixture, no provider calls."""
import functools
import http.server
import threading
from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import ROOT, FIXTURE, Handler

def open_appearance(page):
    page.locator("#settingsBottom").click()
    page.locator('[data-section="appearance"]').click()
    expect(page.locator("[data-layout-settings]")).to_be_visible()

def close_settings(page):
    page.locator("#settingsBack").click()
    expect(page.locator("#workspace")).to_be_visible()

def run():
    server = http.server.HTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=ROOT/"frontend"))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])
            page=browser.new_page(viewport={"width":1440,"height":850})
            page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
            errors=[]
            page.on("pageerror",lambda error:errors.append(str(error)))
            page.route("**/office/**",lambda route:route.fulfill(status=200,content_type="text/html",body=""))
            page.add_init_script("window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"+FIXTURE)
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            page.wait_for_function("window.__ready?.ready")
            assert page.locator("#layoutButton, #layoutMenu, #focusPresets").count()==0
            open_appearance(page)
            expect(page.locator("[data-layout-panel]")).to_have_count(3)
            expect(page.locator('[data-show="office"]')).not_to_be_checked()
            page.locator('[data-show="office"]').check()
            page.locator('[data-move="office"][data-delta="-1"]').click()
            assert page.locator("[data-layout-panel]").evaluate_all("rows=>rows.map(row=>row.dataset.layoutPanel)") == ["conversations","office","chat"]
            page.screenshot(path=str(ROOT/"qa/layout-appearance.png"))
            close_settings(page)
            assert page.locator("#panel-office").bounding_box()["x"]<page.locator("#panel-chat").bounding_box()["x"]
            expect(page.locator("#panel-office")).to_be_visible()
            page.reload()
            page.wait_for_function("window.__ready?.ready")
            expect(page.locator("#panel-office")).to_be_visible()
            assert page.locator("#panel-office").bounding_box()["x"]<page.locator("#panel-chat").bounding_box()["x"]
            open_appearance(page)
            page.locator("#resetLayout").click()
            expect(page.locator('[data-show="office"]')).not_to_be_checked()
            close_settings(page)
            expect(page.locator("#panel-office")).to_be_hidden()
            page.locator("#railOffice").click()
            expect(page.locator("#panel-office")).to_be_visible()
            page.locator("#railOffice").click()
            expect(page.locator("#panel-office")).to_be_hidden()
            page.set_viewport_size({"width":570,"height":720})
            page.wait_for_function("document.querySelector('#workspace').classList.contains('workspace-compact')")
            expect(page.locator("#panel-conversations")).to_be_hidden()
            page.locator("#sidebarToggle").click()
            expect(page.locator("#panel-conversations")).to_be_visible()
            page.keyboard.press("Escape")
            expect(page.locator("#panel-conversations")).to_be_hidden()
            open_appearance(page)
            expect(page.locator('[data-show="conversations"]')).to_be_checked()
            page.locator('[data-show="office"]').check()
            close_settings(page)
            expect(page.locator("#panel-office")).to_be_hidden()
            page.set_viewport_size({"width":1440,"height":850})
            expect(page.locator("#panel-office")).to_be_visible()
            assert not errors,errors
            assert page.evaluate("__testCounters.sends")==0
            browser.close()
        print("PASS Appearance layout controls, reorder/persist/reset, quick controls and narrow overlay")
    finally:
        server.shutdown()
        server.server_close()
if __name__=="__main__":
    run()
