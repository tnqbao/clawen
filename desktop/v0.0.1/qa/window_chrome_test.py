"""Window control placement and interactive no-drag behavior in the native shell."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from runtime_chat_test import FIXTURE, Handler, ROOT


def run():
    serve = functools.partial(Handler, directory=str(ROOT / "frontend"))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), serve) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
            page = browser.new_page(viewport={"width": 1440, "height": 850})
            page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
            page.add_init_script(FIXTURE + """
                if (window === window.top) {
                    window.windowTest = { minimized: 0, maximized: false, closed: 0 };
                    Object.assign(window.runtime, {
                        WindowMinimise: () => windowTest.minimized++,
                        WindowToggleMaximise: () => windowTest.maximized = !windowTest.maximized,
                        WindowIsMaximised: async () => windowTest.maximized,
                        Quit: () => windowTest.closed++,
                    });
                }
            """)
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            chrome = page.locator("#nativeWindowChrome")
            expect(chrome).to_be_visible()
            expect(chrome).to_have_count(1)
            assert chrome.evaluate("node=>node.parentElement.matches('.pane-tabbar,.panel-header')")
            assert chrome.locator(".window-drag-grip").evaluate(
                "node=>getComputedStyle(node).getPropertyValue('--wails-draggable').trim()"
            ) == "drag"
            assert chrome.locator("#windowClose").evaluate(
                "node=>getComputedStyle(node).getPropertyValue('--wails-draggable').trim()"
            ) == "no-drag"

            expect(page.locator("#windowMinimise")).to_have_attribute("aria-label", "Minimize window")
            expect(page.locator("#windowMaximise")).to_have_attribute("aria-label", "Maximize window")
            expect(page.locator("#windowClose")).to_have_attribute("aria-label", "Close Clawen")
            page.locator("#windowMinimise").click()
            assert page.evaluate("windowTest.minimized") == 1
            page.locator("#windowMaximise").click()
            expect(page.locator("#windowMaximise")).to_have_attribute("aria-pressed", "true")
            expect(page.locator("#windowMaximise")).to_have_attribute("aria-label", "Restore window size")
            page.locator("#windowMaximise").click()
            expect(page.locator("#windowMaximise")).to_have_attribute("aria-pressed", "false")

            # The window controls move into the current top-right workspace
            # header rather than covering another panel or adding a titlebar.
            if page.locator("#panel-office").is_hidden():
                page.locator("#railOffice").click()
            expect(chrome).to_be_visible()
            page.wait_for_function("""() => {
                const c = document.querySelector('#nativeWindowChrome').getBoundingClientRect();
                return c.right <= innerWidth && c.top < 48;
            }""")
            page.locator("#railChat").click()
            expect(chrome).to_be_visible()
            page.wait_for_function("document.querySelector('#nativeWindowChrome').parentElement.matches('.pane-tabbar')")
            page.screenshot(path=str(ROOT / "qa/window-chrome.png"))
            page.locator("#windowClose").click()
            assert page.evaluate("windowTest.closed") == 1
            page.evaluate("localStorage.setItem('clawen.ui.language.v1', 'vi')")
            page.reload()
            expect(page.locator("#windowMinimise")).to_have_attribute("aria-label", "Thu nhỏ cửa sổ")
            expect(page.locator("#windowMaximise")).to_have_attribute("aria-label", "Phóng to cửa sổ")
            expect(page.locator("#windowClose")).to_have_attribute("aria-label", "Đóng Clawen")
            page.locator("#windowMaximise").click()
            expect(page.locator("#windowMaximise")).to_have_attribute("aria-label", "Khôi phục kích thước cửa sổ")
            browser.close()
        server.shutdown()

    print("WINDOW CHROME PASS: one native control group, drag/no-drag, min/max/restore/close, header relocation")


if __name__ == "__main__":
    run()
