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
                "localStorage.setItem('clawen.ui.language.v1','en');"
                "window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);" + FIXTURE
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

            pane.locator('[data-action=new-tab]').click()
            expect(tabs).to_have_count(2)

            # Settings/editable fields/dialogs do not dispatch workspace commands.
            page.locator("#searchInput").focus()
            page.keyboard.press("Control+w")
            expect(tabs).to_have_count(2)
            page.locator("#settingsBottom").click()
            page.keyboard.press("Control+w")
            expect(tabs).to_have_count(2)
            page.evaluate("window.dispatchEvent(new Event('clawen:close-settings'))")
            expect(page.locator('body')).not_to_have_class("settings-active")
            page.evaluate("document.querySelector('#settingsDialog').showModal()")
            page.keyboard.press("Control+w")
            expect(tabs).to_have_count(2)
            page.evaluate("document.querySelector('#settingsDialog').close()")

            # Terminal iframe owns terminal key events; Ctrl+W never closes chat from there.
            # A direct parent event on terminal dock control also must not target chat.
            page.locator("#railTerminal").click()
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
            assert not errors, errors
            browser.close()
            print("PASS Ctrl/Meta+W focused tab and split, persisted source, IME/repeat/modifier guards, settings/dialog/input/terminal scope")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run()
