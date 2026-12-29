"""A queued draft for a removed agent must not hold up the next agent."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import ROOT, FIXTURE, Handler, pane, draft, send, click_layout

def run():
    server = http.server.HTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend"))
    threading.Thread(target=server.serve_forever, daemon=True).start()

    fixture = FIXTURE.replace(
        'ListAgents: async () => clone(agents),',
        """ListAgents: async () => clone(agents),
        DeleteAgent: async id => {
            const index = agents.findIndex(agent => agent.id === id);
            if (index < 0 || data.sessions.some(session => session.agentId === id)) throw new Error('Cannot delete agent');
            agents.splice(index, 1);
        },""",
    )
    assert fixture != FIXTURE

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True,args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])
            page = browser.new_page(viewport={"width":1440,"height":850})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.add_init_script("""
                window.addEventListener('clawen:runtime-ready', event=>window.__ready=event.detail);
                window.__holdArrival=true;
                window.addEventListener('message',event=>{
                    if (window.__holdArrival && event.data?.type==='clawen-agent-ready') {
                        window.__arrival = {data:event.data,source:event.source,origin:event.origin};
                        event.stopImmediatePropagation();
                    }
                }, true);
            """ + fixture)
            page.goto(f"http://127.0.0.1:{server.server_port}/", wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            if page.locator("#onboardingDialog[open]").is_visible():
                page.locator("#onboardingSkip").click()

            page.locator('[data-agent="cat4"]').click()
            send(page, 0, "Keep this draft")
            expect(pane(page, 0).locator("[data-queued-prompt]")).to_be_visible()
            click_layout(pane(page, 0), "split-horizontal")
            page.locator('[data-agent="orange"]').click()
            send(page, 1, "fast")
            expect(pane(page, 1).locator("[data-queued-prompt]")).to_be_visible()
            assert page.evaluate("window.__testCounters.sends") == 0

            # Confirm deletion through the actual roster dialog.
            page.evaluate("window.dispatchEvent(new CustomEvent('clawen:manage-agents'))")
            dialog = page.locator("#providerSettingsPage .roster-inline")
            dialog.locator(".roster-row").filter(has_text="Mướp").get_by_role("button", name="Delete", exact=True).click()
            dialog.get_by_role("button", name="Confirm deletion").click()
            expect(dialog.locator(".roster-row").filter(has_text="Mướp")).to_have_count(0)
            page.locator("#settingsBack").click()

            expect(pane(page, 0).locator("[data-queued-prompt]")).to_have_count(0)
            expect(draft(page, 0)).to_have_value("Keep this draft")
            page.wait_for_function("window.__arrival?.data?.id === 'orange'", timeout=30000)
            page.evaluate("window.__holdArrival=false; window.dispatchEvent(new MessageEvent('message', window.__arrival))")
            page.wait_for_function("window.__testCounters.sends === 1")
            expect(pane(page, 1).locator(".pane-transcript")).to_contain_text("complete")
            assert page.evaluate("!JSON.parse(localStorage.getItem('clawen-test-store')).sessions.some(s=>s.agentId==='cat4')")
            assert not errors, errors
            browser.close()
        print("PASS deleted draft agent releases queued successor without losing draft")
    finally:
        server.shutdown()
        server.server_close()

if __name__ == "__main__":
    run()
