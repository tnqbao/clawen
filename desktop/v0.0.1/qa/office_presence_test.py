"""Exercise real presence messaging inside the actual bundled native office."""
import functools
import http.server
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"
API = "document.querySelector('iframe').contentWindow.clawenDemo"
SKINS = ("black", "black", "orange", "calico", "cat4", "cat5", "cat6")


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        if self.path == "/fixture":
            html = b"""<!doctype html><style>html,body{margin:0;height:100%;width:100%}
            iframe{width:100%;height:100%;border:0;display:block}</style>
            <iframe src="/office/index.html"></iframe>"""
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)
            return
        super().do_GET()


def roster(count, *, status="running", open_chats=0):
    return [
        {"id": f"agent-{i}", "name": f"Agent {i}", "avatar": SKINS[i % len(SKINS)],
         "status": status, "openChats": open_chats, "assigned": False}
        for i in range(count)
    ]


def update(page, records):
    page.evaluate("(agents)=>document.querySelector('iframe').contentWindow.postMessage("
                  "{type:'clawen-runtime-presence',agents},location.origin)", records)


def snapshot(page):
    return page.evaluate(API + ".getPresence()")


def wait_for(page, predicate, timeout=60):
    deadline = time.monotonic() + timeout
    observed = []
    while time.monotonic() < deadline:
        state = snapshot(page)
        entry = [agent["mode"] for agent in state["agents"]]
        if not observed or observed[-1] != entry:
            observed.append(entry)
        if predicate(state):
            return state, observed
        page.wait_for_timeout(125)
    raise AssertionError((state, observed))


def agent(state, id="agent-0"):
    return next(a for a in state["agents"] if a["id"] == id)


def verify(base):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1100, "height": 950})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("response", lambda response: errors.append(str(response.status) + " " + response.url)
                if response.status >= 400 else None)
        page.goto(base + "/fixture")
        page.wait_for_function(API + "?.stats().assetsReady", timeout=90000)
        assert snapshot(page)["controlled"] and snapshot(page)["deskCount"] == 0
        assert page.evaluate(API + ".manifest.clips && Object.keys(" + API + ".manifest.clips).length") == 51
        assert page.evaluate(API + ".manifest.clips.toiletPhone !== undefined")
        print("Empty roster and 51 native clips including toiletPhone PASS", flush=True)

        records = roster(7)
        update(page, records)
        state, _ = wait_for(page, lambda s: s["deskCount"] == 7 and
                            len(s["screens"]) == 7 and all(v["ready"] >= 2 and v["blob"]
                                                          for v in s["screens"]))
        assert len({a["home"] for a in state["agents"]}) == 7
        assert state["world"]["height"] > 950
        assert all(a["mode"] == "typing" for a in state["agents"])
        assert agent(state)["avatar"] == agent(state, "agent-1")["avatar"] == "black"
        times = {v["id"]: v["time"] for v in state["screens"]}
        page.wait_for_timeout(700)
        latest = snapshot(page)["screens"]
        assert all(v["time"] != times[v["id"]] for v in latest)
        print("7 independent desks and independent Blob videos (duplicate skin) PASS", flush=True)

        # Running remains present despite zero open chats; completion departs.
        records[0]["status"] = "completed"
        update(page, records)
        state, modes = wait_for(page, lambda s: agent(s)["mode"] == "offstage", timeout=75)
        modes = [row[0] for row in modes]
        assert "standingUp" in modes and "walking" in modes and "leaving" in modes
        assert agent(state)["x"] > state["world"]["width"] and state["deskCount"] == 7
        assert all(a["mode"] == "typing" for a in state["agents"][1:])
        print("Closed completed actor physically leaves; desk reserved PASS", modes, flush=True)

        records[0]["assigned"] = True
        update(page, records)
        state, modes = wait_for(page, lambda s: agent(s)["mode"] == "typing", timeout=75)
        modes = [row[0] for row in modes]
        assert "returning" in modes and "walking" in modes and "sittingDown" in modes
        assert agent(state)["desk"] == agent(state)["home"] and agent(state)["openChats"] == 0
        print("Actual assigned closed chat returns to work PASS", modes, flush=True)

        records[0].update(assigned=False, status="idle", openChats=1)
        update(page, records)
        state, modes = wait_for(page, lambda s: agent(s)["mode"] == "coffee", timeout=75)
        assert agent(state)["desired"] == "leisure"
        print("Open idle chat takes leisure, not fake work PASS", flush=True)
        records[0]["status"] = "running"
        update(page, records)
        state, _ = wait_for(page, lambda s: agent(s)["mode"] == "typing", timeout=75)
        assert agent(state)["desk"] == agent(state)["home"]
        print("Active work interrupts leisure and returns safely PASS", flush=True)

        for count in (6, 3, 1, 0):
            update(page, records[:count])
            state, _ = wait_for(page, lambda s: s["deskCount"] == count)
            assert len(state["agents"]) == count
        assert not errors, errors
        print("Dynamic roster shrink / no JS or asset errors PASS", flush=True)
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
