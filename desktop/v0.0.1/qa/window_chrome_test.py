"""Window control placement and interactive no-drag behavior in the native shell."""
import functools
import http.server
import re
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
            page.add_init_script(FIXTURE + """
                if (window === window.top) {
                    window.windowTest = { minimized: 0, maximized: false, closed: 0 };
                    Object.assign(window.runtime, {
                        Environment: async () => ({platform: 'linux'}),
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
            grip = chrome.locator(".window-drag-grip")
            expect(grip).to_be_visible()
            box = grip.bounding_box()
            assert box["width"] >= 24 and box["height"] >= 28, box
            assert grip.evaluate("""node => {
                const r = node.getBoundingClientRect();
                return document.elementFromPoint(r.x+r.width/2, r.y+r.height/2) === node;
            }"""), "Window drag handle is not hit-testable"
            assert chrome.locator(".window-drag-grip").evaluate(
                "node=>getComputedStyle(node).getPropertyValue('--wails-draggable').trim()"
            ) == "drag"
            assert grip.evaluate("node => getComputedStyle(node).cursor") == "move"
            order = page.locator("#workspace").get_attribute("data-panel-reorder")
            page.mouse.move(box["x"] + box["width"]/2, box["y"] + box["height"]/2)
            page.mouse.down()
            page.mouse.move(box["x"] + box["width"]/2 - 100, box["y"] + 60, steps=5)
            assert not page.locator("#workspace").evaluate("node => node.classList.contains('panel-drag-active')")
            page.mouse.up()
            assert page.locator("#workspace").get_attribute("data-panel-reorder") == order
            tabs = page.locator(".native-window-chrome-host .pane-tabs")
            expect(tabs).to_be_visible()
            lane = tabs.evaluate("""node => {
                const r = node.getBoundingClientRect();
                const y = r.y + r.height/2;
                // A point in the empty part after the active tab, not a control.
                const x = r.right - 12;
                const hit = document.elementFromPoint(x, y);
                return { x, y, drag: getComputedStyle(hit).getPropertyValue('--wails-draggable').trim(),
                    hit: hit === node, width: r.width };
            }""")
            assert lane["hit"] and lane["drag"] == "drag" and lane["width"] >= 100, lane
            page.evaluate("""window.addEventListener('mousedown', event => {
                window.windowDragMouseDown = {
                    drag: getComputedStyle(event.target).getPropertyValue('--wails-draggable').trim(),
                    prevented: event.defaultPrevented
                };
            }, {once: true})""")
            page.mouse.move(lane["x"], lane["y"])
            page.mouse.down()
            page.mouse.move(lane["x"] - 80, lane["y"] + 40, steps=4)
            assert not page.locator("#workspace").evaluate("node => node.classList.contains('panel-drag-active')")
            page.mouse.up()
            assert page.evaluate("window.windowDragMouseDown") == {"drag": "drag", "prevented": False}
            assert tabs.locator(".pane-tab").first.evaluate(
                "node=>getComputedStyle(node).getPropertyValue('--wails-draggable').trim()"
            ) == "no-drag"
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
            expect(grip).to_be_visible()
            assert grip.bounding_box()["height"] >= 28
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
            # A Windows Wails app owns a real system titlebar. Do not mount
            # HTML controls or claim the platform drag region a second time.
            windows = browser.new_page(viewport={"width": 1440, "height": 850})
            windows.add_init_script(FIXTURE + """
                if (window === window.top) {
                    Object.assign(window.runtime, {
                        WindowMinimise() {}, WindowToggleMaximise() {},
                        WindowIsMaximised: async () => false, Quit() {},
                        Environment: async () => ({platform: 'windows'}),
                    });
                }
            """)
            windows.goto(f"http://127.0.0.1:{server.server_port}/")
            expect(windows.locator("body")).to_have_class(
                re.compile("native-system-window-chrome")
            )
            expect(windows.locator("#nativeWindowChrome")).to_have_count(0)
            expect(windows.locator(".toolbar")).to_be_hidden()
            pane_tabs = windows.locator(".pane-tabs:visible").first
            expect(pane_tabs).to_be_visible()
            assert pane_tabs.evaluate(
                "node=>getComputedStyle(node).getPropertyValue('--wails-draggable').trim()"
            ) != "drag"
            # A Wayland compositor owns the native titlebar too. The exact
            # backend policy wins over the generic Linux platform label.
            wayland = browser.new_page(viewport={"width": 1440, "height": 850})
            wayland.add_init_script(FIXTURE + """
                if (window === window.top) {
                    Object.assign(window.runtime, {
                        WindowMinimise() {}, WindowToggleMaximise() {},
                        WindowIsMaximised: async () => false, Quit() {},
                        Environment: async () => ({platform: 'linux'}),
                    });
                    window.nativeThemeCalls = [];
                    window.go.main.Preview = {
                        SystemWindowChrome: async () => true,
                        SetWindowTheme: async mode => {
                            await new Promise(resolve => setTimeout(resolve, mode === 'dark' ? 50 : 0));
                            window.nativeThemeCalls.push(mode);
                        },
                    };
                }
            """)
            wayland.goto(f"http://127.0.0.1:{server.server_port}/")
            expect(wayland.locator("body")).to_have_class(re.compile("native-system-window-chrome"))
            expect(wayland.locator("#nativeWindowChrome")).to_have_count(0)
            expect(wayland.locator(".toolbar")).to_be_hidden()
            assert wayland.locator(".pane-tabs:visible").first.evaluate(
                "node=>getComputedStyle(node).getPropertyValue('--wails-draggable').trim()"
            ) != "drag"
            # Theme startup and rapid changes reach the native binding in
            # order, without mounting a replacement HTML titlebar.
            wayland.wait_for_function("nativeThemeCalls.join(',') === 'light'")
            wayland.evaluate("""async () => {
                const { setTheme } = await import('/theme.js');
                setTheme('dark');
                setTheme('dracula');
                setTheme('light');
                setTheme('light');
            }""")
            wayland.wait_for_function("nativeThemeCalls.join(',') === 'light,dark,dracula,light'")
            expect(wayland.locator("html")).to_have_attribute("data-theme", "light")
            expect(wayland.locator("#nativeWindowChrome")).to_have_count(0)
            browser.close()
        server.shutdown()

    print("WINDOW CHROME PASS: one native control group, drag/no-drag, min/max/restore/close, header relocation")


if __name__ == "__main__":
    run()
