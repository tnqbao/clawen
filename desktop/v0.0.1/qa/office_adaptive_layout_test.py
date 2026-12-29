"""Check adaptive amenity placement and real paths without moving user state."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright

from office_presence_test import API, FRONTEND, Handler, roster, snapshot, update, wait_for, agent
from office_summon_test import summon, release


def verify(base):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox", "--renderer-process-limit=2"])
        page = browser.new_page(viewport={"width": 1100, "height": 950})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/fixture")
        page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)

        records = roster(6)
        for count in (2, 4, 6, 2):
            update(page, records[:count])
            state, _ = wait_for(page, lambda s: s["deskCount"] == count and agent(s)["mode"] == "typing")
            zones = {z["id"]: z for z in page.evaluate(API + ".zones")}
            if count <= 2:
                assert zones["coffee"]["y"] > 300 and zones["run"]["x"] > 700
                assert zones["toilet"]["x"] > 700 and zones["rest"]["x"] < 300
            elif count <= 4:
                assert 400 < zones["rest"]["x"] < 630 and zones["toilet"]["x"] > 700
            else:
                assert all(z["x"] < 300 for z in zones.values())
            paths = page.evaluate("""() => {
                const a = document.querySelector('iframe').contentWindow.clawenDemo;
                const actor = a.getState().find(item => item.id === 'agent-0');
                return Object.fromEntries(a.zones.map(z => [z.id,a.planRoute(actor,{kind:'zone',id:z.id})]));
            }""")
            for zone_id, path in paths.items():
                assert len(path) >= 2 and path[-1]["local"], (count, zone_id, path)
                assert path[-1]["access"]["id"] == zone_id
            assert state["deskCount"] == count

        # Exercise actual relocated treadmill movement and a physical return.
        records[0].update(status="idle", openChats=1)
        update(page, records[:2])
        summon(page, "agent-0", "layout-initial")
        wait_for(page, lambda s: s["summon"] and s["summon"]["ready"])
        release(page, "agent-0", "layout-initial")
        page.evaluate(API + ".select('agent-0',false);" + API + ".toZone('run')")
        state, _ = wait_for(page, lambda s: agent(s)["mode"] == "run")
        assert agent(state)["x"] > 700
        summon(page, "agent-0", "layout-return")
        state, modes = wait_for(page, lambda s: s["summon"] and s["summon"]["ready"])
        assert agent(state)["mode"] == "seatedIdle" and agent(state)["desk"] == agent(state)["home"]
        assert any("walking" in row for row in modes)
        assert not errors, errors
        browser.close()
        print("PASS adaptive sparse/mid/dense layout, real aisle routes and relocated treadmill return", flush=True)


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
