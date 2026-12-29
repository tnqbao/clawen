"""Exercise the actual office renderer at native portrait dock and full view sizes."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright

from office_presence_test import API, FRONTEND, Handler, roster, snapshot, update, wait_for


def verify(base):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 290, "height": 670})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/fixture")
        page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)

        frame = page.frame_locator("iframe")
        records = roster(1)
        update(page, records)
        wait_for(page, lambda state: state["deskCount"] == 1 and len(state["screens"]) == 1
                 and state["screens"][0]["ready"] >= 2)
        assert page.evaluate(API + ".getCamera().zoom") > 1.6
        assert frame.locator("#compactOfficeCount").inner_text() == "1 agent · 1 working"

        assert frame.locator(".camera-controls").count() == 0
        frame.locator("#office").press("0")
        assert page.evaluate(API + ".getCamera().zoom") == 1
        frame.locator("#office").press("f")
        assert page.evaluate(API + ".getCamera().zoom") > 1.6

        page.evaluate(API + ".setTheme(true)")
        assert frame.locator("html").get_attribute("data-theme") == "dark"
        page.evaluate(API + ".setTheme(false)")

        page.set_viewport_size({"width": 1100, "height": 950})
        page.wait_for_timeout(250)
        assert page.evaluate(API + ".getCamera().zoom") == 1
        assert frame.locator("#compactOfficeSummary").is_hidden()

        page.set_viewport_size({"width": 290, "height": 670})
        page.wait_for_timeout(250)
        assert page.evaluate(API + ".getCamera().zoom") > 1.6
        assert frame.locator("#compactOfficeSummary").is_visible()

        records[0].update(status="idle", openChats=1)
        update(page, records)
        state, _ = wait_for(page, lambda state: state["agents"][0]["mode"] == "coffee", 60)
        assert state["agents"][0]["desired"] == "leisure"

        # A new expanded roster remains independent of compact camera layout.
        expanded = roster(7)
        update(page, expanded)
        state, _ = wait_for(page, lambda state: state["deskCount"] == 7)
        assert state["world"]["height"] > 950
        assert len({agent["home"] for agent in state["agents"]}) == 7
        assert not errors, errors
        browser.close()

    print("PASS: portrait auto-frame, complete overview, dark, maximize, resize, leisure, dynamic roster")


def main():
    handler = functools.partial(Handler, directory=FRONTEND)
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            verify(f"http://127.0.0.1:{server.server_port}")
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
