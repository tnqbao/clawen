"""Office UI locale review against the same real renderer and two languages."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright

from office_presence_test import API, FRONTEND, Handler, roster, snapshot, update, wait_for
from office_summon_test import summon


def verify(base):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
        for language, expected in (
            ("en", {"office": "Office", "zoom": "Zoom in", "fit": "Auto fit",
                    "work": "Reading file", "count": "1 agent · 1 working", "ready": "Ready"}),
            ("vi", {"office": "Văn phòng", "zoom": "Phóng to", "fit": "Tự động vừa khung",
                    "work": "Đọc tệp", "count": "1 agent · 1 đang làm việc", "ready": "Sẵn sàng"}),
        ):
            page = browser.new_page(viewport={"width": 290, "height": 670})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            if language == "vi":
                page.add_init_script("localStorage.setItem('clawen.ui.language.v1','vi')")
            page.goto(base + "/fixture")
            page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
            frame = page.frame_locator("iframe")
            assert frame.locator("#sceneOffice").inner_text() == expected["office"]
            assert frame.locator("#zoomIn").get_attribute("aria-label") == expected["zoom"]
            assert frame.locator("#compactFit").get_attribute("aria-label") == expected["fit"]
            records = roster(1)
            records[0].update(name="Mèo của tôi", screenKey="work-file", activityLabel="Đọc tệp")
            update(page, records)
            state, _ = wait_for(page, lambda s: s["deskCount"] == 1
                                and s["agents"][0]["screenKey"] == "work-file")
            assert state["agents"][0]["name"] == "Mèo của tôi"
            assert state["agents"][0]["activityLabel"] == "Đọc tệp"
            assert frame.locator("#compactOfficeState").inner_text() == expected["work"]
            assert frame.locator("#compactOfficeCount").inner_text() == expected["count"]
            assert frame.locator("#zoomReset").inner_text() == "100%"
            summon(page, "agent-0", "ready-test")
            records[0].update(status="idle", openChats=1)
            update(page, records)
            wait_for(page, lambda s: s["summon"] and s["summon"]["ready"]
                     and s["agents"][0]["standby"])
            assert frame.locator("#compactOfficeState").inner_text() == expected["ready"]
            assert not errors, errors
            page.close()
            print(f"{language} static labels, ARIA, actual task and readiness OK")
        browser.close()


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
