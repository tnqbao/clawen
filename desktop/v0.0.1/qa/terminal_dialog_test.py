"""Regression for explicit terminal access in the three-panel desktop shell."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from terminal_ui_test import FRONTEND, MOCK, QuietHandler


def run():
    handler = functools.partial(QuietHandler, directory=str(FRONTEND))

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()

        with sync_playwright() as runner:
            browser = runner.chromium.launch(headless=True, args=["--no-sandbox"])
            page = browser.new_page(viewport={"width": 1440, "height": 850})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))

            # Inject only into the top-level frame, just like a Wails host.
            page.add_init_script(f"""
            if (window.parent === window) {{
                ({MOCK})();
                Object.assign(window.go.main.Runtime, {{
                    async ListAgents() {{ return []; }},
                    async ListProjects() {{ return []; }},
                    async ListWorkspaces() {{ return []; }},
                    async ListProviders() {{ return []; }},
                    async ListSessions() {{ return []; }},
                    async ListMessages() {{ return []; }}
                }});
            }}
            """)
            page.goto(f"http://127.0.0.1:{server.server_port}/")

            expect(page.locator("#terminalDialog")).not_to_be_visible()
            assert page.locator("#terminalFrame").get_attribute("src") is None
            assert page.evaluate("terminalTestCalls.open.length") == 0

            page.locator("#terminalButton").click()
            expect(page.locator("#terminalDialog")).to_be_visible()
            terminal = page.frame_locator("#terminalFrame")
            expect(terminal.locator("#chooseWorkspace")).to_be_enabled()
            assert page.evaluate("terminalTestCalls.open.length") == 0

            terminal.locator("#chooseWorkspace").click()
            expect(terminal.locator("#openTerminal")).to_be_enabled()
            terminal.locator("#openTerminal").click()
            expect(terminal.locator("#closeTerminal")).to_be_enabled()
            assert page.evaluate("terminalTestCalls.open.length") == 1

            page.locator("#hideTerminal").click()
            expect(page.locator("#terminalDialog")).not_to_be_visible()
            assert page.evaluate("terminalTestCalls.close.length") == 0

            page.locator("#terminalButton").click()
            expect(terminal.locator("#closeTerminal")).to_be_enabled()
            assert page.evaluate("terminalTestCalls.open.length") == 1

            terminal.locator("#closeTerminal").click()
            expect(terminal.locator("#openTerminal")).to_be_enabled()
            assert page.evaluate("terminalTestCalls.close") == ["session-1"]
            assert not errors, errors

            browser.close()

        server.shutdown()

    print("TERMINAL DIALOG PASS: explicit mount, native parent bridge, no auto-launch, hide/reopen retains session, explicit close")


if __name__ == "__main__":
    run()
