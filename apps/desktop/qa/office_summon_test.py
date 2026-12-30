"""Verify chat arrival acknowledgments against actual native office movement."""
import functools
import http.server
import threading
import time

from playwright.sync_api import sync_playwright

from office_presence_test import API, FRONTEND, Handler, roster, snapshot, update, wait_for


def send(page, kind, **fields):
    page.evaluate("(message)=>document.querySelector('iframe').contentWindow.postMessage(message,location.origin)",
                  {"type": kind, **fields})


def summon(page, id, token):
    send(page, "clawen-agent-summon", id=id, token=token)


def release(page, id, token):
    send(page, "clawen-agent-release", id=id, token=token)


def receipts(page):
    return page.evaluate("window.arrivals")


def wait_arrival(page, token, timeout=80):
    deadline = time.monotonic() + timeout
    modes = set()
    sprint = False
    while time.monotonic() < deadline:
        state = snapshot(page)
        current = state["summon"]
        if current:
            a = next((a for a in page.evaluate(API + ".getState()") if a["id"] == current["id"]), None)
            if a:
                modes.add(a["mode"])
                sprint |= a["mode"] == "walking" and a["running"]
        arrival = next((event for event in receipts(page) if event["token"] == token), None)
        if arrival:
            assert arrival["desk"] == arrival["home"], arrival
            assert arrival["mode"] in ("seatedIdle", "typing"), arrival
            assert arrival["atSeat"], arrival
            return arrival, modes, sprint
        page.wait_for_timeout(35)
    raise AssertionError((token, snapshot(page), modes))


def verify(base):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1100, "height": 950})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base + "/fixture")
        page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
        page.evaluate("""()=>{
            window.arrivals=[];
            window.addEventListener('message',event=>{
                const frame=document.querySelector('iframe');
                if(event.source!==frame.contentWindow||event.data?.type!=='clawen-agent-ready')return;
                const api=frame.contentWindow.clawenDemo;
                const a=api.getPresence().agents.find(a=>a.id===event.data.id);
                const d=api.desks[a.home];
                window.arrivals.push({...event.data,desk:a.desk,home:a.home,mode:a.mode,
                    atSeat:Math.abs(a.x-d.x)<.02&&Math.abs(a.y-d.y-41)<.02});
            });
        }""")

        records = roster(2)
        records[0].update(status="idle", openChats=1)
        update(page, records)
        wait_for(page, lambda state: state["deskCount"] == 2)
        summon(page, "agent-0", "seat")
        arrival, _, _ = wait_arrival(page, "seat", 5)
        assert arrival["mode"] == "seatedIdle"
        page.wait_for_timeout(2600)
        assert snapshot(page)["agents"][0]["mode"] == "seatedIdle"
        print("Seated summon immediate; focused chat holds seat PASS", flush=True)

        release(page, "agent-0", "seat")
        wait_for(page, lambda state: state["agents"][0]["mode"] == "coffee", 60)
        assert len(receipts(page)) == 1
        print("Release resumes actual coffee leisure PASS", flush=True)

        # Hide the actual iframe: timer must progress the same authored path
        # without video paints or fixed delay acknowledgments.
        send(page, "clawen-office-visibility", visible=False)
        page.evaluate("document.querySelector('iframe').style.display='none'")
        frames = page.evaluate(API + ".stats().frames")
        summon(page, "agent-0", "coffee-return")
        page.wait_for_timeout(50)
        assert not any(event["token"] == "coffee-return" for event in receipts(page))
        arrival, modes, sprint = wait_arrival(page, "coffee-return")
        assert "putCoffee" in modes and "walking" in modes and "sittingDown" in modes, modes
        assert sprint, modes
        assert page.evaluate(API + ".stats().frames") <= frames + 1
        assert all(screen["paused"] for screen in snapshot(page)["screens"])
        assert not snapshot(page)["visible"]
        print("Hidden summon puts cup down, runs, sits, acknowledges; no paints PASS", sorted(modes), flush=True)

        page.evaluate("document.querySelector('iframe').style.display='block'")
        page.set_viewport_size({"width": 290, "height": 670})
        send(page, "clawen-office-visibility", visible=True)
        page.wait_for_timeout(300)
        assert snapshot(page)["visible"]

        # Switching chats supersedes an outstanding summon. Old token release
        # cannot clear the new focused agent or cause an obsolete ready event.
        records[0].update(openChats=0)
        update(page, records)
        release(page, "agent-0", "coffee-return")
        wait_for(page, lambda state: state["agents"][0]["mode"] == "walking")
        summon(page, "agent-0", "old")
        summon(page, "agent-1", "latest")
        release(page, "agent-0", "old")
        release(page, "agent-1", "wrong-token")
        arrival, _, _ = wait_arrival(page, "latest", 5)
        assert arrival["mode"] == "typing"
        assert snapshot(page)["summon"]["token"] == "latest"
        assert not any(event["token"] == "old" for event in receipts(page))
        release(page, "agent-1", "latest")
        wait_for(page, lambda state: state["summon"] is None)
        assert snapshot(page)["agents"][1]["mode"] == "typing"

        wait_for(page, lambda state: state["agents"][0]["mode"] == "offstage", 80)
        records[0].update(openChats=1)
        update(page, records)
        summon(page, "agent-0", "reopened")
        arrival, modes, sprint = wait_arrival(page, "reopened")
        assert "returning" in modes and "walking" in modes and "sittingDown" in modes
        assert sprint
        assert snapshot(page)["agents"][0]["desired"] == "ready"
        assert not any(event["token"] == "old" for event in receipts(page))
        assert not errors, errors
        print("Stale tokens, switch, close/reopen from edge, narrow dock PASS", flush=True)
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
