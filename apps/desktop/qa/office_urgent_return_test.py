"""A called agent leaves real leisure quickly, without skipping physical arrival."""
import argparse
import functools
import http.server
import math
import threading
import time

from playwright.sync_api import sync_playwright
from office_presence_test import API, FRONTEND, Handler, roster, snapshot, update, wait_for
from office_summon_test import summon, release


def actor(page):
    return next(a for a in page.evaluate(API + ".getState()") if a["id"] == "agent-0")


def observe_return(page, until, token=None):
    started = time.monotonic()
    previous = actor(page)
    previous_time = started
    modes = set()
    sprint = False
    peak_speed = 0
    while time.monotonic() - started < 14:
        current = actor(page)
        now = time.monotonic()
        modes.add(current["mode"])
        distance = math.hypot(current["x"]-previous["x"], current["y"]-previous["y"])
        if current["mode"] != "returning" and previous["mode"] != "offstage":
            # No snapping across the office. The authored gate-in and chair
            # transitions have their own faster root curves.
            assert distance < 380 * (now-previous_time) + 75, (current, previous, distance)
        if current["mode"] == previous["mode"] == "walking":
            peak_speed = max(peak_speed, distance / max(now-previous_time, .001))
        if current["mode"] == "walking" and current["running"]:
            sprint = True
        previous, previous_time = current, now
        if until():
            # The renderer may complete between the observation and predicate.
            current = actor(page)
            modes.add(current["mode"])
            assert current["desk"] == current["home"]
            assert current["mode"] in ("typing", "seatedIdle")
            assert "walking" in modes and "sittingDown" in modes and sprint, modes
            assert peak_speed > 100, (peak_speed, modes)
            if token:
                assert snapshot(page)["summon"]["ready"]
            return modes, now-started, peak_speed
        page.wait_for_timeout(45)
    raise AssertionError((token, modes, actor(page), snapshot(page)))


def verify(base, scenario="all"):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 550, "height": 700})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/fixture")
        page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
        records = roster(2)
        records[0].update(status="idle", openChats=1)
        update(page, records)
        wait_for(page, lambda s: s["deskCount"] == 2)
        summon(page, "agent-0", "initial")
        wait_for(page, lambda s: s["summon"] and s["summon"]["ready"])
        previous_token = "initial"
        zones = ("run", "rest", "toilet", "coffee")
        selected_zones = zones
        if scenario != "all":
            selected_zones = (scenario,) if scenario in zones else ()
        for zone in selected_zones:
            # Drive only the existing authored leisure action, not actor
            # coordinates, so the fixture traverses the real navigation mesh.
            release(page, "agent-0", previous_token)
            page.evaluate(f"{API}.select('agent-0',false)")
            page.evaluate(f"{API}.toZone('{zone}')")
            wait_for(page, lambda s: s["agents"][0]["mode"] == zone, 80)
            token = "call-" + zone
            summon(page, "agent-0", token)
            assert not snapshot(page)["summon"]["ready"]
            modes, seconds, peak = observe_return(page, lambda: snapshot(page)["summon"]["ready"], token)
            if zone == "rest":
                assert "descending" in modes
            if zone == "toilet":
                assert "toiletRise" in modes
            if zone == "coffee":
                assert "putCoffee" in modes
            print(f"{zone}: called -> seated {seconds:.2f}s, peak {peak:.0f}px/s, {sorted(modes)}", flush=True)
            previous_token = token

        if scenario in ("all", "delegated", "outside"):
            # An approved/assigned worker also rushes home without a focused chat.
            release(page, "agent-0", previous_token)
            page.evaluate(f"{API}.toZone('toilet')")
            wait_for(page, lambda s: s["agents"][0]["mode"] == "toilet", 80)
            records[0].update(openChats=0, assigned=True)
            update(page, records)
            modes, seconds, peak = observe_return(page, lambda: actor(page)["mode"] == "typing")
            assert "toiletRise" in modes
            assert snapshot(page)["summon"] is None
            print(f"delegated worker: {seconds:.2f}s, peak {peak:.0f}px/s", flush=True)

        if scenario in ("all", "outside"):
            records[0].update(assigned=False)
            update(page, records)
            wait_for(page, lambda s: s["agents"][0]["mode"] == "offstage", 80)
            summon(page, "agent-0", "outside-call")
            modes, seconds, peak = observe_return(page, lambda: snapshot(page)["summon"]["ready"], "outside-call")
            assert "returning" in modes
            print(f"outside: {seconds:.2f}s, peak {peak:.0f}px/s", flush=True)
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenario", default="all", choices=("all", "run", "rest", "toilet", "coffee", "delegated", "outside"),
                        help="Run a bounded independent case with unchanged movement assertions; outside includes delegated setup.")
    args = parser.parse_args()
    handler = functools.partial(Handler, directory=FRONTEND)
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            verify(f"http://127.0.0.1:{server.server_port}", args.scenario)
        finally:
            server.shutdown()
