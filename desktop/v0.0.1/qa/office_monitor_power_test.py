"""Assigned monitors stay lit for open chats / team work, independent of actor pose."""
import functools
import http.server
import json
import threading

from playwright.sync_api import sync_playwright

from office_presence_test import API, FRONTEND, Handler, agent, roster, snapshot, update, wait_for
from office_window_header_test import MOCK
from team_office_handoff_test import state, task


def monitor_luminance(page, desk):
    # The non-compact camera fits the full world. Sample the upper-left area
    # of the physical monitor, clear of both mascot head and desktop icons.
    return page.evaluate("""desk => {
        const office = document.querySelector('iframe').contentWindow;
        const demo = office.clawenDemo, d = demo.desks[desk];
        const stats = demo.stats(), canvas = office.document.getElementById('office');
        const ctx = canvas.getContext('2d'), world = demo.getPresence().world;
        const scale = stats.cameraRaster;
        const left = (canvas.width - world.width * scale) / 2;
        const top = (canvas.height - world.height * scale) / 2;
        const pixel = ctx.getImageData(
            Math.round(left + (d.x - 30) * scale),
            Math.round(top + (d.y - 52) * scale), 1, 1).data;
        return (pixel[0] + pixel[1] + pixel[2]) / 3;
    }""", desk)


def assert_power(page, desk, lit):
    page.wait_for_timeout(200)
    brightness = monitor_luminance(page, desk)
    assert brightness > 100 if lit else brightness < 55, (desk, lit, brightness)


def idle_away(s):
    a = agent(s)
    return a["mode"] == "coffee" and a["desk"] is None


def verify_docked(browser, base):
    page = browser.new_page(viewport={"width": 1200, "height": 950})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base + "/fixture")
    page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
    records = roster(3, status="idle", open_chats=0)
    records[0].update(status="running", openChats=1, screenKey="work-file")
    records[1].update(openChats=1)
    update(page, records)
    wait_for(page, lambda s: s["deskCount"] == 3 and
             any(v["id"] == "agent-0" and v["key"] == "work-file" for v in s["screens"]))
    assert_power(page, 2, False)

    # The model stops; its open chat still owns a lit desktop, even when the
    # mascot physically walks away to coffee. No task video is playing.
    records[0]["status"] = "completed"
    update(page, records)
    s, _ = wait_for(page, idle_away)
    assert agent(s)["standby"] and agent(s)["screenKey"] is None
    assert not any(v["id"] == "agent-0" for v in s["screens"])
    assert_power(page, 0, True)
    assert agent(s, "agent-1")["standby"] or agent(s, "agent-1")["screenKey"].startswith("game-")
    assert_power(page, 2, False)

    records[0]["openChats"] = 0
    update(page, records)
    s, _ = wait_for(page, lambda s: agent(s)["desired"] == "absent")
    assert not agent(s)["standby"]
    assert_power(page, 0, False)

    # Team participants with no ordinary chats reserve their own lit desktops;
    # a queued task is not a running work clip. Completion releases power.
    state(page, 1, [task("queued", worker="agent-2")], reconcile=True)
    s, _ = wait_for(page, lambda s: agent(s, "agent-2")["desired"] == "ready")
    assert agent(s, "agent-2")["standby"] and agent(s, "agent-2")["screenKey"] is None
    assert agent(s, "agent-0")["desired"] == "coordinating"
    assert agent(s, "agent-0")["screenKey"] == "team-progress"
    assert not agent(s, "agent-0")["standby"]
    assert_power(page, 0, True)
    assert_power(page, 2, True)
    state(page, 2, [task("cancelled", worker="agent-2")], reconcile=True)
    s, _ = wait_for(page, lambda s: agent(s, "agent-2")["desired"] == "absent")
    assert not agent(s, "agent-2")["standby"]
    assert agent(s, "agent-0")["coordination"] is None
    assert not agent(s, "agent-0")["standby"]
    assert_power(page, 0, False)
    assert_power(page, 2, False)
    assert not errors, errors
    page.close()
    print("PASS docked: completed → coffee standby, independent dark desk, team queued → closed", flush=True)


def verify_detached(browser, base):
    page = browser.new_page(viewport={"width": 1200, "height": 950})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    agents = roster(2, status="idle", open_chats=0)
    agents[0].update(status="running", openChats=1, screenKey="work-main")
    initial = {"agents": agents, "selected": "agent-0", "summon": None, "theme": "dark", "locale": "en"}
    page.add_init_script(MOCK + "if (window === window.top) window.fixture.state = " + json.dumps(initial) + ";")
    page.goto(base + "/office-window.html")
    page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
    wait_for(page, lambda s: s["deskCount"] == 2 and agent(s)["screenKey"] == "work-main")
    agents[0]["status"] = "idle"
    page.evaluate("state => fixture.push(state)", {**initial, "agents": agents})
    s, _ = wait_for(page, idle_away)
    assert agent(s)["standby"] and agent(s)["screenKey"] is None
    assert_power(page, 0, True)
    assert_power(page, 1, False)
    agents[0]["openChats"] = 0
    page.evaluate("state => fixture.push(state)", {**initial, "agents": agents})
    s, _ = wait_for(page, lambda s: agent(s)["desired"] == "absent")
    assert not agent(s)["standby"]
    assert_power(page, 0, False)
    assert not errors, errors
    page.close()
    print("PASS detached: real renderer with native binding fixture, open standby → closed dark", flush=True)


def main():
    handler = functools.partial(Handler, directory=FRONTEND)
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(headless=True, args=["--no-sandbox", "--renderer-process-limit=2"])
                base = f"http://127.0.0.1:{server.server_port}"
                verify_docked(browser, base)
                verify_detached(browser, base)
                browser.close()
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
