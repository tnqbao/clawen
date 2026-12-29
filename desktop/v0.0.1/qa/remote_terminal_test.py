"""Remote selection is explicit; no real SSH, WSL or shell is started."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from runtime_chat_test import Handler, ROOT
from terminal_ux_test import create_page

REMOTE = """
if (window === window.top) {
    window.remoteTargets = [
        {id:'remote-a',name:'Fixture SSH',kind:'ssh',scope:'scope-a',directory:'/fixture/remote',available:true},
        {id:'remote-b',name:'Fixture WSL',kind:'wsl',scope:'scope-b',directory:'/fixture/wsl',available:false},
    ];
    window.remoteStarts = [];
    const bridge = window.go.main.Runtime;
    bridge.ListRemoteTerminalTargets = async () => structuredClone(window.remoteTargets);
    bridge.OpenRemoteTerminal = async (id,scope,cols,rows) => {
        const target = window.remoteTargets.find(entry => entry.id === id && entry.scope === scope && entry.available);
        if (!target) throw new Error('Fixture stale host');
        window.remoteStarts.push({id,scope,cols,rows});
        return {id:'remote-session',cwd:target.directory,shell:'SSH',remote:true};
    };
}
"""


def run():
    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu"])
            page = create_page(browser, f"http://127.0.0.1:{server.server_port}/", REMOTE)
            page.locator("#railTerminal").click()
            terminal = page.frame_locator("#terminalFrame")
            expect(terminal.locator("#closeTerminal")).to_be_visible()
            assert page.evaluate("remoteStarts.length") == 0
            terminal.locator("#closeTerminal").click()

            select = terminal.locator("#terminalHostSelect")
            expect(select).to_be_visible()
            expect(select).to_be_enabled()
            select.select_option("remote-b")
            expect(terminal.locator("#openTerminal")).to_be_disabled()
            expect(terminal.locator("#terminalStatus")).to_contain_text("Host unavailable")
            assert page.evaluate("remoteStarts.length") == 0

            select.select_option("remote-a")
            expect(terminal.locator("#openTerminal")).to_be_enabled()
            expect(terminal.locator("#workspacePath")).to_have_attribute("title", "/fixture/remote")
            expect(terminal.locator("#chooseWorkspace")).to_be_disabled()
            assert page.evaluate("remoteStarts.length") == 0
            assert page.evaluate("themeTerminal.opened.length") == 1

            terminal.locator("#openTerminal").click()
            expect(terminal.locator("#terminalShellName")).to_have_text("SSH")
            expect(terminal.locator("#closeTerminal")).to_have_attribute("aria-label", "Disconnect remote terminal")
            expect(select).to_be_disabled()
            assert page.evaluate("remoteStarts.length") == 1
            assert page.evaluate("remoteStarts[0].scope") == "scope-a"
            assert page.evaluate("themeTerminal.opened.length") == 1
            page.locator("[data-project-id=project-a] [data-action=project-new-chat]").first.click()
            page.locator("[data-action=pick-workspace]:visible").first.click()
            page.locator(".roster-dialog:visible .roster-workspace").filter(has_text="Existing folder").get_by_role("button",name="Open",exact=True).click()
            expect(terminal.locator("#workspacePath")).to_have_attribute("title", "/fixture/remote")

            terminal.locator("#closeTerminal").click()
            expect(terminal.locator("#terminalStatus")).to_contain_text("detached jobs may continue")
            page.evaluate("window.remoteTargets = []")
            terminal.locator("#hideTerminal").click()
            page.locator("#railTerminal").click()
            expect(terminal.locator("#openTerminal")).to_be_disabled()
            expect(select).to_have_value("remote-a")
            assert page.evaluate("remoteStarts.length") == 1
            assert page.evaluate("themeTerminal.opened.length") == 1

            select.select_option("")
            expect(terminal.locator("#workspacePath")).to_have_attribute("title", "/fixture/standalone")
            expect(terminal.locator("#openTerminal")).to_be_enabled()
            assert page.evaluate("remoteStarts.length") == 1
            assert page.evaluate("themeTerminal.opened.length") == 1
            page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print("PASS explicit remote start, unavailable target, binding and disconnect, no automatic fallback.")


if __name__ == "__main__":
    run()
