"""Pointer and keyboard pane reordering against the actual workspace shell."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from runtime_chat_test import FIXTURE, ROOT, Handler


def center(locator):
    box = locator.bounding_box()
    assert box is not None
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def header(page, panel):
    return page.locator(f'[data-drag-panel="{panel}"]:visible').first


def order(page):
    return page.locator(".panel:visible").evaluate_all(
        "panes => panes.sort((a,b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)"
        ".map(pane => pane.dataset.panel)"
    )


def start_drag(page, source):
    # Drag the actual noninteractive title/text or empty tab strip.
    point = header(page, source).evaluate("""node => {
        const rect = node.getBoundingClientRect();
        const y = rect.y + rect.height / 2;
        for (let x = rect.x + 3; x < rect.right - 3; x += 4) {
            const target = document.elementFromPoint(x, y);
            if (target?.closest('[data-drag-panel]') !== node) continue;
            if (!target.closest('button,a,summary,[role=tab],.native-window-controls,.pane-layout-menu')) {
                return [x, y];
            }
        }
        throw new Error('No draggable title/blank header area');
    }""")
    x, y = point
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 8, y + 8, steps=2)


def verify(base):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1440, "height": 850})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script("window.addEventListener('clawen:runtime-ready', e => window.__ready=e.detail);" + FIXTURE)
        page.route("**/office/**", lambda route: route.fulfill(status=200, content_type="text/html", body=""))
        page.goto(base)
        page.wait_for_function("window.__ready?.ready")
        page.locator("#railOffice").click()
        assert order(page) == ["conversations", "chat", "office"]
        expect(header(page, "chat")).to_be_visible()
        assert page.locator(".panel-drag-grip").count() == 0
        tab = page.locator(".pane-tab-label:visible").first
        tab.click()
        expect(page.locator("#workspace")).not_to_have_class("workspace panel-drag-active")
        layout = page.locator(".pane-layout-menu > summary:visible").first
        layout.click()
        expect(page.locator(".pane-layout-options:visible")).to_be_visible()
        layout.press("Escape")

        start_drag(page, "office")
        chat = page.locator("#panel-chat").bounding_box()
        page.mouse.move(chat["x"] + 25, chat["y"] + 100, steps=10)
        expect(page.locator(".panel-drop-line")).to_be_visible()
        page.mouse.up()
        expect(page.locator(".panel-drop-line")).to_be_hidden()
        assert order(page) == ["conversations", "office", "chat"]

        page.reload()
        page.wait_for_function("window.__ready?.ready")
        assert order(page) == ["conversations", "office", "chat"]
        header(page, "conversations").press("Alt+ArrowRight")
        assert order(page) == ["office", "conversations", "chat"]
        expect(page.locator(".panel-drag-announcement")).to_contain_text("position 2")

        start_drag(page, "chat")
        page.keyboard.press("Escape")
        page.mouse.up()
        assert order(page) == ["office", "conversations", "chat"]

        page.evaluate("""() => {
            document.documentElement.dataset.officeDetachAvailable = 'true';
            document.addEventListener('clawen:detach-office', () => window.detaches = (window.detaches || 0) + 1);
        }""")
        start_drag(page, "office")
        target = page.locator(".panel-detach-target")
        expect(target).to_be_visible()
        page.mouse.move(*center(target), steps=8)
        expect(target).to_have_class("panel-detach-target panel-detach-target-active")
        page.mouse.up()
        assert page.evaluate("window.detaches") == 1
        assert order(page) == ["office", "conversations", "chat"]

        page.set_viewport_size({"width": 570, "height": 720})
        expect(page.locator("#workspace")).to_have_attribute("data-panel-reorder", "false")
        expect(header(page, "chat")).to_have_attribute("tabindex", "-1")
        page.set_viewport_size({"width": 1440, "height": 850})
        expect(page.locator("#workspace")).to_have_attribute("data-panel-reorder", "true")
        assert order(page) == ["office", "conversations", "chat"]
        assert not errors, errors
        assert page.evaluate("__testCounters.sends") == 0
        browser.close()


def main():
    handler = functools.partial(Handler, directory=ROOT / "frontend")
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            verify(f"http://127.0.0.1:{server.server_port}/")
        finally:
            server.shutdown()
    print("PASS: pointer drag/reorder, reload, keyboard, cancel, detach request and narrow window")


if __name__ == "__main__":
    main()
