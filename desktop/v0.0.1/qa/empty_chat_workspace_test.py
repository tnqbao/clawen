"""Close the real final chat without inventing another active tab or losing drafts."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright
from runtime_chat_test import ROOT, FIXTURE, Handler


def assert_empty(page):
    expect(page.locator(".workspace-empty")).to_be_visible()
    expect(page.locator("#paneWorkspace")).to_have_attribute("data-panes", "0")
    expect(page.locator(".chat-pane, .pane-tab, .pane-draft")).to_have_count(0)
    expect(page.locator(".agent-session-row[aria-current=true]")).to_have_count(0)
    snapshot = page.evaluate("JSON.parse(localStorage.getItem('clawen.ui.panes.v1'))")
    assert snapshot["panes"] == [] and snapshot["focusedPaneID"] == "", snapshot
    expect(page.locator("#terminalDock")).to_have_attribute("data-workspace-id", "")


def open_source(page):
    row = page.locator('[data-session="minh-1"]')
    if not row.is_visible():
        page.locator('[data-agent-toggle="black"]').click()
    row.click()
    expect(page.locator(".pane-focused .pane-transcript")).to_contain_text("Historical answer")


def run():
    server = http.server.HTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"])
            page = browser.new_page(viewport={"width": 1440, "height": 850})
            page.set_default_timeout(5000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.add_init_script(
                "if(!localStorage.getItem('clawen.ui.language.v1'))localStorage.setItem('clawen.ui.language.v1','en');"
                "window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"
                "window.__hold=true;window.addEventListener('message',e=>{"
                "if(window.__hold&&e.data?.type==='clawen-agent-ready'){"
                "window.__arrival={source:e.source,data:e.data};e.stopImmediatePropagation()}},true);" + FIXTURE
            )
            page.goto(f"http://127.0.0.1:{server.server_port}/", wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            if page.locator("#onboardingDialog[open]").is_visible():
                page.locator("#onboardingSkip").click()
            open_source(page)
            pane = page.locator(".pane-focused")
            draft = pane.locator('[data-part=draft]')
            draft.fill("saved source draft")
            page.evaluate("""() => {
                window.__rosters=[];
                const frame=document.querySelector('#officeFrame').contentWindow;
                const post=frame.postMessage;
                frame.postMessage=function(message,...args){
                    if(message?.type==='clawen-runtime-presence') window.__rosters.push(message.agents);
                    return post.call(this,message,...args);
                };
            }""")
            pane.locator('.pane-tab-close').click()
            assert_empty(page)
            expect(page.locator('.workspace-empty h2')).to_have_text('No open chats')
            assert page.evaluate("window.__rosters.at(-1).every(agent=>agent.openChats===0 && agent.status!=='running')")
            assert page.evaluate("window.__testCounters.sends")==0

            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            assert_empty(page)
            open_source(page)
            expect(draft).to_have_value("saved source draft")
            draft.press("Control+w")
            assert_empty(page)

            # New chat is explicit and draft-only chat remains recoverable.
            page.locator('[data-action=empty-new-chat]').click()
            expect(page.locator(".pane-tab")).to_have_count(1)
            draft.fill("parked last draft")
            tab_id = pane.locator('.pane-tab.tab-active [role=tab]').get_attribute("data-tab")
            draft.press("Control+w")
            assert_empty(page)
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            assert_empty(page)
            parked = page.locator(f'[data-draft-tab="{tab_id}"]')
            if not parked.is_visible():
                page.locator('[data-agent-toggle="black"]').click()
            parked.click()
            expect(draft).to_have_value("parked last draft")
            draft.press("Control+w")
            assert_empty(page)

            # Two-pane focus and final-close operate in both orientations.
            for direction in ("horizontal", "vertical"):
                open_source(page)
                pane.locator('.pane-layout-menu summary').click()
                pane.locator(f'[data-action=split-{direction}]').click()
                expect(page.locator(".chat-pane")).to_have_count(2)
                pane.locator(".pane-tab-close").click()
                expect(page.locator(".chat-pane")).to_have_count(1)
                expect(draft).to_have_value("saved source draft")
                pane.locator(".pane-tab-close").click()
                assert_empty(page)

            # Guard queued and actual running response; neither is silently cancelled.
            open_source(page)
            draft.fill("cancel me")
            draft.press("Control+Enter")
            expect(pane.locator('[data-queued-prompt]')).to_be_visible()
            pane.locator(".pane-tab-close").click()
            expect(pane.locator('[data-queued-prompt]')).to_be_visible()
            expect(page.locator("#toast")).to_contain_text("Cancel the queued message")
            pane.locator('[data-action=cancel]').click()
            expect(draft).to_have_value("cancel me")

            draft.press("Control+Enter")
            page.wait_for_function("window.__arrival")
            page.evaluate("window.__hold=false;window.dispatchEvent(new MessageEvent('message',window.__arrival))")
            page.wait_for_function("window.__testCounters.sends===1")
            expect(pane.locator('[data-queued-prompt]')).to_have_count(0)
            pane.locator(".pane-tab-close").click()
            expect(page.locator("#toast")).to_contain_text("Stop the running response")
            expect(pane.locator(".pane-tab")).to_have_count(1)
            pane.locator('[data-action=cancel]').click()
            page.wait_for_function("JSON.parse(localStorage.getItem('clawen-test-store')).sessions.find(s=>s.id==='minh-1').status==='cancelled'")
            pane.locator(".pane-tab-close").click()
            assert_empty(page)

            page.evaluate("localStorage.setItem('clawen.ui.language.v1','vi')")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            assert_empty(page)
            expect(page.locator(".workspace-empty h2")).to_have_text("Không có hội thoại đang mở")
            page.set_viewport_size({"width": 390, "height": 780})
            assert page.locator(".workspace-empty").evaluate("el=>el.scrollWidth<=el.clientWidth+1")
            page.screenshot(path="/tmp/clawen-empty-chat-vi-390.png")
            assert not errors, errors
            browser.close()
            print("PASS final X and Ctrl+W, no pane/active ID after reload, real history and parked drafts, explicit new/reopen, both splits, queued/running stop guards, empty office/terminal projection, EN/VI")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run()
