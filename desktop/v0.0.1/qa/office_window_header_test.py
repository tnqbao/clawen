"""Detached Office header: real rendered UI, simulated native bindings (no paid provider calls)."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from runtime_chat_test import ROOT, Handler

MOCK = """
if (window === window.top) {
  window.fixture = {closed: 0, relays: [], state: null};
  window.runtime = { EventsOn(name, callback) { window.fixture.push = callback; return () => {}; } };
  window.go = {main: {OfficeView: {
      Initial: async() => window.fixture.state,
      Relay: async event => window.fixture.relays.push(event),
      Close: async() => window.fixture.closed++,
  }}};
}
"""


def agent(status, open_chats):
    return {"id": "a", "name": "Test", "avatar": "black", "openChats": open_chats, "status": status}


def verify(base):
    import json

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox"])
        for locale, theme, label, context, status in [
            ("en", "light", "Return Office to workspace", "Team workspace", "1 working"),
            ("vi", "dracula", "Đưa văn phòng về không gian làm việc", "Không gian làm việc nhóm", "1 đang làm việc"),
        ]:
            page = browser.new_page(viewport={"width": 920, "height": 780})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            initial = {"agents": [agent("running", 1)], "selected": "a", "summon": None,
                       "theme": theme, "locale": locale}
            page.add_init_script(MOCK + "if (window === window.top) window.fixture.state = " + json.dumps(initial) + ";")
            page.route("**/office/index.html", lambda route: route.fulfill(
                status=200, content_type="text/html",
                body="<script>window.received=[];addEventListener('message', e=>received.push(e.data));parent.postMessage({type:'clawen-office-ready'}, '*')</script>"))
            page.goto(base + "/office-window.html")
            page.wait_for_function("fixture.relays.some(event => event.type === 'ready')")
            expect(page.locator("html")).to_have_attribute("data-theme", theme)
            expect(page.locator("html")).to_have_attribute("lang", locale)
            expect(page.locator("#officeWindowContext")).to_have_text(context)
            expect(page.locator("#officeWindowStatus")).to_have_text(status)
            expect(page.locator("#dockOffice")).to_have_attribute("aria-label", label)
            expect(page.locator("#dockOffice")).to_have_attribute("title", label)
            expect(page.locator("#dockOffice")).to_have_text("")
            assert page.locator("#dockOffice svg").count() == 1

            page.screenshot(path=str(ROOT / "qa" / ("office-window-header-" + locale + ".png")), clip={"x": 0, "y": 0, "width": 920, "height": 85})
            updated = {**initial, "agents": [agent("idle", 1)], "theme": "dark"}
            page.evaluate("state => fixture.push(state)", updated)
            expect(page.locator("#officeWindowStatus")).to_have_text(
                "1 present" if locale == "en" else "1 đang có mặt")
            expect(page.locator("html")).to_have_attribute("data-theme", "dark")

            # A team worker with no active chat still counts as working;
            # the detached renderer receives an initial baseline, then live state.
            team = {"sequence": 10, "tasks": [{"id": "task", "runId": "run", "leadId": "lead",
                     "workerId": "a", "attemptId": "attempt", "status": "running"}], "events": []}
            lead = {**agent("idle", 0), "id": "lead", "name": "Coordinator"}
            with_lead = {**updated, "agents": [*updated["agents"], lead]}
            page.evaluate("state => fixture.push(state)", {**with_lead, "team": team})
            expected = status + (" · 1 coordinating" if locale == "en" else " · 1 đang điều phối")
            expect(page.locator("#officeWindowStatus")).to_have_text(expected)
            page.wait_for_function("document.querySelector('iframe').contentWindow.received.some(e=>e.type==='clawen-team-state'&&e.reconcile&&e.team.sequence===10)")
            team = {"sequence": 11, "tasks": [{**team["tasks"][0], "status": "cancelled"}], "events": []}
            page.evaluate("state => fixture.push(state)", {**with_lead, "team": team})
            expect(page.locator("#officeWindowStatus")).to_have_text(
                "1 present" if locale == "en" else "1 đang có mặt")
            page.wait_for_function("document.querySelector('iframe').contentWindow.received.some(e=>e.type==='clawen-team-state'&&!e.reconcile&&e.team.sequence===11)")

            page.set_viewport_size({"width": 320, "height": 600})
            expect(page.locator("#dockOffice")).to_be_visible()
            expect(page.locator("#dockOffice")).to_have_text("")
            assert page.evaluate("document.body.scrollWidth <= innerWidth")
            box = page.locator("#dockOffice").bounding_box()
            assert box["x"] + box["width"] < 321 and box["height"] >= 30
            page.locator("#dockOffice").click()
            assert page.evaluate("fixture.closed") == 1
            assert not errors, errors
            page.close()
        browser.close()


def main():
    handler = functools.partial(Handler, directory=ROOT / "frontend")
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            verify(f"http://127.0.0.1:{server.server_port}")
        finally:
            server.shutdown()
    print("PASS detached Office header: EN/VI, theme, live count, 320px compact, return action")


if __name__ == "__main__":
    main()
