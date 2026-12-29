"""Check the real chat and Office toolbar with simulated native bindings."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from runtime_chat_test import FIXTURE, Handler, ROOT, click_layout


def size(node):
    return node.bounding_box()


def fits(page, panel, selector):
    box = size(panel)
    for item in panel.locator(selector).all():
        if not item.is_visible():
            continue
        rect = size(item)
        assert rect["x"] >= box["x"] - 1
        assert rect["x"] + rect["width"] <= box["x"] + box["width"] + 1
        assert rect["width"] >= 21
        assert rect["height"] >= 26
        assert rect["x"] + rect["width"] <= page.viewport_size["width"]


def run(base):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1440, "height": 850})
        page.add_init_script("window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);" + FIXTURE + """
            if (window === window.top) {
                Object.assign(window.runtime, {
                        Environment: async () => ({platform: 'linux'}),
                    WindowMinimise(){}, WindowToggleMaximise(){},
                    WindowIsMaximised:async()=>false, Quit(){},
                });
                window.__officeOpenCount = 0;
                window.go.main.OfficeWindow = { Active:async()=>false, Open:async state=>{window.__officeOpenCount++;window.__officeOpenState=state}, Update:async()=>{}, Dock:async()=>{} };
            }
        """)
        page.route("**/office/**", lambda route: route.fulfill(status=200, content_type="text/html", body=""))
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base)
        page.wait_for_function("window.__ready?.ready")

        page.locator("#railOffice").click()
        office = page.locator("#panel-office")
        chat = page.locator("#panel-chat")
        expect(office.locator(".office-header-actions #detachOffice")).to_be_visible()
        expect(office.locator("#detachOffice")).to_have_attribute("aria-label", "Open Office in a separate window")
        expect(office.locator("#detachOffice")).to_have_attribute("title", "Open Office in a separate window")
        expect(office.locator("#detachOffice")).to_have_text("")
        assert office.locator("#detachOffice svg").count() == 1
        assert page.locator(".panel-drag-grip").count() == 0
        assert office.locator(".office-header").evaluate(
            "node => getComputedStyle(node).getPropertyValue('--wails-draggable').trim()"
        ) == "no-drag"
        expect(office.locator(".office-header-actions #maximizeOffice")).to_be_visible()
        assert office.locator(".panel-title svg").count() == 0
        assert size(office.locator("#maximizeOffice"))["x"] > size(office.locator("#detachOffice"))["x"]
        expect(page.locator("#nativeWindowChrome")).to_be_visible()
        fits(page, office, ".office-header-actions button, .native-window-controls button")
        fits(page, chat, ".pane-actions .pane-icon, .native-window-controls button")
        page.screenshot(path=str(ROOT / "qa/workspace-header-wide.png"))
        assert size(office.locator("#detachOffice"))["width"] == size(office.locator("#maximizeOffice"))["width"]
        office.locator("#maximizeOffice").click()
        expect(office.locator("#detachOffice")).to_have_text("")
        assert size(office.locator("#detachOffice"))["width"] == size(office.locator("#maximizeOffice"))["width"]
        office.locator("#maximizeOffice").click()
        expect(chat).to_be_visible()


        page.locator("#railChat").click()
        page.locator("#sidebarToggle").click()
        page.set_viewport_size({"width": 380, "height": 700})
        page.wait_for_function("document.querySelector('#workspace').classList.contains('workspace-compact')")
        expect(page.locator("#nativeWindowChrome")).to_be_visible()
        fits(page, chat, ".pane-actions .pane-icon, .native-window-controls button")
        tab = chat.locator(".pane-tab:visible").first
        expect(tab).to_be_visible()
        assert size(tab)["width"] >= 45
        layout_menu = chat.locator(".pane-layout-menu")
        menu = layout_menu.locator("summary")
        options = layout_menu.locator(".pane-layout-options")
        menu.click()
        expect(options).to_be_visible()
        fits(page, chat, ".pane-layout-menu .pane-layout-option")
        page.screenshot(path=str(ROOT / "qa/workspace-header-compact.png"))
        menu.press("Escape")
        expect(options).to_be_hidden()
        click_layout(chat, "split-horizontal")
        expect(page.locator(".chat-pane")).to_have_count(2)
        expect(page.locator(".pane-focused [data-action=next-pane]")).to_be_visible()
        click_layout(page.locator(".pane-focused"), "close-pane")
        expect(page.locator(".chat-pane")).to_have_count(1)
        page.set_viewport_size({"width": 1440, "height": 850})
        if not office.is_visible():
            page.locator("#railOffice").click()
        page.evaluate("""window.dispatchEvent(new CustomEvent('clawen:team-office-state',{detail:{
            sequence:10,tasks:[{id:'task',runId:'team',leadId:'black',workerId:'orange',status:'running',
            attemptId:'attempt',goal:'private-goal'}],events:[]}}))""")
        expect(page.locator("#officeStatus")).to_have_text("1 working · 1 coordinating")
        office.locator("#detachOffice").click()
        page.wait_for_function("window.__officeOpenCount === 1")
        assert page.evaluate("window.__officeOpenState.team.sequence") == 10
        assert page.evaluate("!('goal' in window.__officeOpenState.team.tasks[0])")
        assert not errors, errors

        # The public browser preview has no native Office binding.
        preview = browser.new_page()
        preview.route("**/office/**", lambda route: route.fulfill(status=200, content_type="text/html", body=""))
        preview.goto(base)
        expect(preview.locator("#maximizeOffice")).to_be_attached()
        expect(preview.locator("#detachOffice")).to_have_count(0)
        expect(preview.locator("html")).not_to_have_attribute("data-office-detach-available", "true")
        browser.close()


def main():
    handler = functools.partial(Handler, directory=ROOT / "frontend")
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            run(f"http://127.0.0.1:{server.server_port}/")
        finally:
            server.shutdown()
    print("PASS: grouped Office/native/chat controls, hitboxes, compact tabs, menu Escape, split and close")


if __name__ == "__main__":
    main()
