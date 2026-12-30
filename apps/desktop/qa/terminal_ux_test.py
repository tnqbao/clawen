"""The first explicit dock-open starts one shell; agent and layout operations never do."""

import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from project_sidebar_test import PROJECTS
from runtime_chat_test import FIXTURE, Handler, ROOT
from theme_terminal_test import TERMINAL

DEFER_CONTEXT = """
if (window === window.top) {
    const bridge = window.go.main.Runtime;
    const resolve = bridge.TerminalStartDirectory;
    bridge.TerminalStartDirectory = async id => {
        await new Promise(ready => { window.releaseTerminalDirectory = ready; });
        return resolve(id);
    };
}
"""

DEFER_PICK = """
if (window === window.top) {
    const bridge = window.go.main.Runtime;
    bridge.PickWorkspace = async () => new Promise(resolve => { window.finishPicker = resolve; });
}
"""

FAIL_ONCE = """
if (window === window.top) {
    const bridge = window.go.main.Runtime;
    const open = bridge.OpenContextTerminal;
    window.terminalAttempts = 0;
    bridge.OpenContextTerminal = async (...args) => {
        if (++window.terminalAttempts === 1) throw new Error('Fixture startup failure');
        return open(...args);
    };
}
"""


def create_page(browser, url, script):
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.set_default_timeout(7000)
    page.route("**/office/**", lambda route: route.fulfill(status=200, content_type="text/html", body=""))
    page.add_init_script("window.addEventListener('clawen:runtime-ready', e=>window.__ready=e.detail);" +
                         FIXTURE + PROJECTS + TERMINAL + script)
    page.goto(url)
    page.wait_for_function("window.__ready?.ready")
    if page.locator("#onboardingSkip").is_visible():
        page.locator("#onboardingSkip").click()
    return page


def run():
    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend")
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/"
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"])
            page = create_page(browser, url, DEFER_CONTEXT)
            pane = page.locator(".pane-focused")
            pane.locator("[data-part=draft]").fill("Fixture agent message")
            pane.locator("[data-part=send]").click()
            expect(pane.locator(".pane-transcript")).to_contain_text("Fixture agent message")
            assert page.locator("#terminalFrame").get_attribute("src") is None
            assert page.evaluate("themeTerminal.opened.length") == 0
            if pane.locator("[data-part=cancel]").is_visible():
                pane.locator("[data-part=cancel]").click()

            page.locator("[data-project-id=project-a] [data-action=project-new-chat]").first.click()
            expect(page.locator("#terminalDock")).to_have_attribute("data-workspace-id", "workspace-a")
            page.locator("#railTerminal").click()
            terminal = page.frame_locator("#terminalFrame")
            page.wait_for_function("typeof window.releaseTerminalDirectory === 'function'")
            page.locator("#railTerminal").click()
            expect(page.locator("#terminalDock")).to_be_hidden()
            page.evaluate("releaseTerminalDirectory()")
            expect(terminal.locator("#workspacePath")).to_have_text("/fixture/project/source")
            assert page.evaluate("themeTerminal.opened.length") == 0
            page.locator("#railTerminal").click()
            expect(terminal.locator(".xterm-rows")).to_contain_text("/fixture/project/source")
            assert page.evaluate("themeTerminal.opened.length") == 1
            assert page.evaluate("themeTerminal.written.length") == 0
            page.locator("#railTerminal").click()
            page.locator("#railTerminal").click()
            assert page.evaluate("themeTerminal.opened.length") == 1
            page.close()

            page = create_page(browser, url, FAIL_ONCE)
            page.locator("#railTerminal").click()
            terminal = page.frame_locator("#terminalFrame")
            expect(terminal.locator("#terminalStatus")).to_contain_text("Fixture startup failure")
            expect(terminal.locator("#openTerminal")).to_be_enabled()
            assert page.evaluate("terminalAttempts") == 1
            terminal.locator("#hideTerminal").click()
            page.locator("#railTerminal").click()
            assert page.evaluate("terminalAttempts") == 1
            terminal.locator("#openTerminal").click()
            expect(terminal.locator(".xterm-rows")).to_contain_text("Clawen QA local shell")
            assert page.evaluate("terminalAttempts") == 2
            assert page.evaluate("themeTerminal.written.length") == 0
            page.close()
            page = create_page(browser, url, DEFER_PICK)
            page.locator("[data-project-id=project-a] [data-action=project-new-chat]").first.click()
            page.locator("#railTerminal").click()
            terminal = page.frame_locator("#terminalFrame")
            expect(terminal.locator(".xterm-rows")).to_contain_text("/fixture/project/source")
            terminal.locator("#closeTerminal").click()
            expect(terminal.locator("#openTerminal")).to_be_enabled()

            # A cancelled picker must not leave workspace A's label for B.
            terminal.locator("#chooseWorkspace").click()
            page.wait_for_function("typeof window.finishPicker === 'function'")
            page.locator("[data-action=pick-workspace]:visible").first.click()
            page.locator(".roster-dialog:visible .roster-workspace").filter(has_text="Existing folder").get_by_role("button",name="Open",exact=True).click()
            expect(terminal.locator("#openTerminal")).to_be_disabled()
            page.evaluate("finishPicker('')")
            expect(terminal.locator("#workspacePath")).to_have_attribute("title", "/fixture/standalone")
            expect(terminal.locator("#openTerminal")).to_be_enabled()

            # Even an accepted old picker result cannot change the new workspace.
            terminal.locator("#chooseWorkspace").click()
            page.wait_for_function("typeof window.finishPicker === 'function'")
            page.locator("[data-project-id=project-a] [data-action=project-new-chat]").first.click()
            page.evaluate("finishPicker('/fixture/obsolete-choice')")
            expect(terminal.locator("#workspacePath")).to_have_attribute("title", "/fixture/project/source")
            expect(terminal.locator("#openTerminal")).to_be_enabled()
            terminal.locator("#openTerminal").click()
            expect(terminal.locator(".xterm-rows")).to_contain_text("/fixture/project/source")
            assert page.evaluate("themeTerminal.opened.at(-1).cwd") == "/fixture/project/source"
            page.locator("[data-action=pick-workspace]:visible").first.click()
            page.locator(".roster-dialog:visible .roster-workspace").filter(has_text="Existing folder").get_by_role("button",name="Open",exact=True).click()
            expect(terminal.locator("#workspacePath")).to_have_attribute("title", "/fixture/project/source")
            terminal.locator("#closeTerminal").click()
            expect(terminal.locator("#workspacePath")).to_have_attribute("title", "/fixture/standalone")
            page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    print("PASS provider send does not open shell; first explicit project terminal waits while hidden; no duplicate start; error restart is explicit.")


if __name__ == "__main__":
    run()
