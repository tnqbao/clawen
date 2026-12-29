"""Real shell keyboard behavior using local synthetic runtime binding only."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright
from runtime_chat_test import ROOT, FIXTURE, Handler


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
                "window.addEventListener('message',e=>{if(e.data?.type==='clawen-agent-ready')e.stopImmediatePropagation()},true);" + FIXTURE
            )
            page.goto(f"http://127.0.0.1:{server.server_port}/", wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            if page.locator("#onboardingDialog[open]").is_visible():
                page.locator("#onboardingSkip").click()

            pane = page.locator(".pane-focused")
            tabs = pane.locator(".pane-tab")
            page.locator('[data-session="minh-1"]').click()
            while pane.locator(".pane-tab:not(.tab-active) .pane-tab-close").count():
                pane.locator(".pane-tab:not(.tab-active) .pane-tab-close").first.click()
            original = tabs.first.locator('[role=tab]').get_attribute("data-tab")
            draft = pane.locator('[data-part=draft]')
            draft.fill("persistent source draft")
            pane.locator('[data-action=new-tab]').click()
            expect(tabs).to_have_count(2)
            active = pane.locator(".pane-tab.tab-active [role=tab]")
            expect(active).not_to_have_attribute("data-tab", original)

            # Modified, repeated and IME key events must never close a tab.
            draft.focus()
            for modifiers in ("ctrlKey:true,shiftKey:true", "ctrlKey:true,altKey:true",
                              "ctrlKey:true,isComposing:true", "ctrlKey:true,repeat:true"):
                draft.evaluate("el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'w',bubbles:true,cancelable:true,"+modifiers+"}))")
                expect(tabs).to_have_count(2)

            # Ctrl+W must close precisely the active tab, not the persisted conversation.
            draft.press("Control+w")
            expect(tabs).to_have_count(1)
            expect(active).to_have_attribute("data-tab", original)
            expect(draft).to_have_value("persistent source draft")
            expect(page.locator('[data-session="minh-1"]')).to_have_count(1)
            assert not page.is_closed()

            # Unsaved draft-only tabs can be closed and reopened even across reload.
            draft.press("Control+n")
            expect(tabs).to_have_count(2)
            new_id = active.get_attribute("data-tab")
            draft.fill("parked unsent draft")
            draft.press("Control+Tab")
            expect(active).to_have_attribute("data-tab", original)
            draft.press("Control+Shift+Tab")
            expect(active).to_have_attribute("data-tab", new_id)
            expect(draft).to_have_value("parked unsent draft")
            draft.press("Control+w")
            expect(tabs).to_have_count(1)
            expect(page.locator(f'[data-draft-tab="{new_id}"]')).to_contain_text("parked unsent draft")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            page.locator(f'[data-draft-tab="{new_id}"]').click()
            expect(draft).to_have_value("parked unsent draft")
            expect(tabs).to_have_count(2)
            draft.press("Control+w")
            expect(tabs).to_have_count(1)

            pane.locator('[data-action=new-tab]').click()
            expect(tabs).to_have_count(2)

            # Settings/editable fields/dialogs do not dispatch workspace commands.
            page.locator("#searchInput").focus()
            page.keyboard.press("Control+w")
            expect(tabs).to_have_count(2)
            draft.focus()
            draft.press("Control+,")
            expect(page.locator('body.settings-active')).to_have_count(1)
            page.locator('#providerSettingsPage [data-section=shortcuts]').click()
            expect(page.locator('#providerSettingsPage .shortcut-key')).to_have_count(7)
            expect(page.locator('#providerSettingsPage')).to_contain_text("Ctrl/⌘+W")
            expect(page.locator('#providerSettingsPage .shortcut-key').filter(has_text="Enter")).to_have_text("Enter")
            page.keyboard.press("Control+w")
            expect(tabs).to_have_count(2)
            page.evaluate("window.dispatchEvent(new Event('clawen:close-settings'))")
            expect(page.locator('body.settings-active')).to_have_count(0)
            page.evaluate("document.querySelector('#settingsDialog').showModal()")
            page.keyboard.press("Control+w")
            expect(tabs).to_have_count(2)
            page.evaluate("document.querySelector('#settingsDialog').close()")

            # Terminal iframe owns terminal key events; Ctrl+W never closes chat from there.
            # A direct parent event on terminal dock control also must not target chat.
            draft.focus()
            draft.press("Control+`")
            expect(page.locator("#terminalDock")).to_be_visible()
            page.locator("#terminalResize").focus()
            page.keyboard.press("Control+w")
            expect(tabs).to_have_count(2)
            page.locator("#railTerminal").click()
            draft.focus()
            draft.press("Meta+w")
            expect(tabs).to_have_count(1)
            expect(active).to_have_attribute("data-tab", original)

            # Only focused split pane is closed; other pane and source transcript survive.
            pane.locator(".pane-layout-menu summary").click()
            pane.locator("[data-action=split-horizontal]").click()
            expect(page.locator(".chat-pane")).to_have_count(2)
            second = page.locator(".pane-focused")
            page.locator("[data-agent-toggle=orange]").click()
            page.locator('[data-session="cam-1"]').click()
            second.locator('[data-part=draft]').focus()
            page.keyboard.press("Control+w")
            expect(page.locator(".chat-pane")).to_have_count(1)
            expect(page.locator(".pane-focused .pane-tab.tab-active [role=tab]")).to_have_attribute("data-tab", original)
            expect(page.locator('.pane-focused [data-part=draft]')).to_have_value("persistent source draft")
            assert page.evaluate("window.__testCounters.sends") == 0

            # Retain queued message and protect against unintended provider launch.
            draft = page.locator(".pane-focused [data-part=draft]")
            draft.fill("queued draft")
            draft.press("Enter")
            expect(page.locator(".pane-focused [data-queued-prompt]")).to_be_visible()
            page.locator(".pane-focused [data-action=cancel]").focus()
            page.keyboard.press("Control+w")
            expect(page.locator(".pane-focused [data-queued-prompt]")).to_be_visible()
            expect(page.locator("#toast")).to_contain_text("Cancel the queued message")
            page.locator(".pane-focused [data-action=cancel]").click()
            expect(draft).to_have_value("queued draft")
            assert page.evaluate("window.__testCounters.sends") == 0

            page.evaluate("localStorage.setItem('clawen.ui.language.v1','vi')")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            page.locator("#settingsBottom").click()
            page.locator('#providerSettingsPage [data-section=shortcuts]').click()
            expect(page.locator('#providerSettingsPage')).to_contain_text("Đóng hội thoại đang chọn")
            expect(page.locator('#providerSettingsPage .shortcut-key')).to_have_count(7)
            assert not errors, errors
            browser.close()
            print("PASS Ctrl/Meta+W focused tab and split, persistent session/draft-only recovery after reload, tab cycling/new chat/settings/terminal, scope and guards")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run()
