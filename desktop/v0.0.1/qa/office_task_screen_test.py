"""Real task-screen selection, independent media, quiet dock and standby."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright

from office_presence_test import API, FRONTEND, Handler, roster, snapshot, update, wait_for
from office_summon_test import send, summon


def screen(state, id):
    return next((video for video in state["screens"] if video["id"] == id), None)


def agent(state, id):
    return next(actor for actor in state["agents"] if actor["id"] == id)


def matches(state, id, key):
    video = screen(state, id)
    return video and video["key"] == key and video["ready"] >= 2 and not video["paused"]


def verify(base):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1100, "height": 950})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/fixture")
        page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
        frame = page.frame_locator("iframe")

        records = roster(2)
        records[0].update(screenKey="work-main", activityLabel="Đang xử lý yêu cầu")
        records[1].update(screenKey="work-app", activityLabel="Dùng ứng dụng")
        update(page, records)
        state, _ = wait_for(page, lambda s: matches(s, "agent-0", "work-main")
                            and matches(s, "agent-1", "work-app"))
        assert all(video["blob"] for video in state["screens"])
        assert frame.locator('video[data-screen-for="agent-0"]').count() == 1
        assert frame.locator('video[data-screen-for="agent-1"]').count() == 1

        for key, label in (("work-file", "Đọc tệp"), ("work-browser", "Duyệt web"),
                           ("work-main", "Chạy lệnh")):
            before = screen(snapshot(page), "agent-1")["time"]
            records[0].update(screenKey=key, activityLabel=label)
            update(page, records)
            state, _ = wait_for(page, lambda s: matches(s, "agent-0", key)
                                and matches(s, "agent-1", "work-app"))
            assert agent(state, "agent-0")["screenKey"] == key
            assert agent(state, "agent-0")["activityLabel"] == label
            page.wait_for_timeout(400)
            assert screen(snapshot(page), "agent-1")["time"] != before
            assert frame.locator('video[data-screen-for="agent-0"]').count() == 1
        print("Actual main → file → browser → main, second independent clip PASS", flush=True)

        # Ignore malicious/unclassified labels and keys; text-only work is main.
        records[0].update(screenKey="untrusted", activityLabel="private/path or prompt")
        update(page, records)
        state, _ = wait_for(page, lambda s: agent(s, "agent-0")["activityLabel"] == "")
        assert agent(state, "agent-0")["screenKey"] == "work-main"

        # Completion + focused summon means neutral desktop instead of working.
        summon(page, "agent-0", "ready")
        records[0].update(status="idle", openChats=1, screenKey="work-browser")
        update(page, records)
        state, _ = wait_for(page, lambda s: s["summon"] and s["summon"]["ready"]
                            and agent(s, "agent-0")["standby"])
        assert agent(state, "agent-0")["screenKey"] is None
        assert screen(state, "agent-0") is None
        assert matches(state, "agent-1", "work-app")
        print("Ready idle standby; no fake task video PASS", flush=True)

        # Hide actual iframe, then new real task category. Do not continue
        # old video playback and do not decode a new video until visible.
        send(page, "clawen-office-visibility", visible=False)
        page.evaluate("document.querySelector('iframe').style.display='none'")
        records[0].update(status="running", screenKey="work-file", activityLabel="Sửa tệp")
        records[1].update(screenKey="work-windows", activityLabel="Công cụ")
        update(page, records)
        state, _ = wait_for(page, lambda s: not s["visible"] and
                            agent(s, "agent-0")["screenKey"] == "work-file")
        assert not any(video["key"] == "work-app" or not video["paused"] for video in state["screens"])
        page.evaluate("document.querySelector('iframe').style.display='block'")
        send(page, "clawen-office-visibility", visible=True)
        wait_for(page, lambda s: matches(s, "agent-0", "work-file")
                 and matches(s, "agent-1", "work-windows"))
        print("Hidden/off playback stops, actual new keys resume independently PASS", flush=True)

        page.set_viewport_size({"width": 290, "height": 670})
        page.wait_for_timeout(300)
        assert frame.locator("#zoomReset").inner_text() == "100%"
        assert frame.locator("#compactFit svg").count() == 1
        assert not frame.locator("#compactFit").inner_text().strip()
        assert frame.locator("#compactOfficeState").inner_text() == "Editing file"
        frame.locator("#zoomIn").click()
        assert frame.locator("#zoomReset").inner_text() != "100%"
        frame.locator("#compactFit").click()
        assert frame.locator("#zoomReset").inner_text() == "100%"
        page.evaluate(API + ".setTheme(true)")
        assert frame.locator("html").get_attribute("data-theme") == "dark"
        page.evaluate(API + ".setTheme(false)")

        send(page, "clawen-agent-release", id="agent-0", token="ready")
        records[0].update(status="idle", openChats=0)
        update(page, records)
        state, _ = wait_for(page, lambda s: agent(s, "agent-0")["desired"] == "absent"
                            and screen(s, "agent-0") is None)
        assert not agent(state, "agent-0")["standby"]
        assert not errors, errors
        print("Quiet icon Fit, relative 100%, portrait light/dark, closed monitor off PASS", flush=True)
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
