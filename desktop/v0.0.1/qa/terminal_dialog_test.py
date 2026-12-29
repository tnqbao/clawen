"""Regression for the embedded terminal dock and explicit native PTY lifecycle."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from terminal_ui_test import FRONTEND, MOCK, QuietHandler

PROOF = FRONTEND.parent / "qa"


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
                window.__terminalOpenDelay = 300;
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

            expect(page.locator("#terminalDock")).not_to_be_visible()
            assert page.locator("#terminalFrame").get_attribute("src") is None
            assert page.evaluate("terminalTestCalls.open.length") == 0

            draft = page.locator("[data-part=draft]").first
            draft.fill("Hội thoại đang soạn")
            page.locator("#railTerminal").click()
            expect(draft).to_have_value("Hội thoại đang soạn")
            expect(page.locator("#terminalDock")).to_be_visible()
            expect(page.locator("#railTerminal")).to_have_attribute("aria-pressed", "true")
            assert page.locator("#terminalDock").evaluate("node => node.parentElement.id") == "panel-chat"
            assert page.locator("#terminalDock").evaluate("node => node.tagName !== 'DIALOG'")
            expect(page.locator("#paneWorkspace")).to_be_visible()
            terminal = page.frame_locator("#terminalFrame")
            expect(terminal.locator("#chooseWorkspace")).to_be_enabled()
            assert page.evaluate("terminalTestCalls.open.length") == 0

            expect(terminal.locator("#terminalEmpty")).to_be_visible()
            expect(terminal.locator("#terminalEmptyTitle")).to_have_text("Shell is not running")
            expect(page.locator("body")).to_have_attribute("data-terminal-active", "false")
            expect(page.locator("body")).to_have_attribute("data-terminal-busy", "false")
            assert terminal.locator("#terminalContainer").evaluate("node => getComputedStyle(node).visibility") == "hidden"
            page.screenshot(path=str(PROOF / "terminal-dock-empty.png"))

            dock = page.locator("#terminalDock")
            initial_height = dock.bounding_box()["height"]
            page.locator("#terminalResize").focus()
            page.keyboard.press("ArrowUp")
            assert dock.bounding_box()["height"] > initial_height
            terminal.locator("#expandTerminal").click()
            expect(terminal.locator("#expandTerminal")).to_have_attribute("aria-pressed", "true")
            expanded = dock.bounding_box()["height"]
            assert expanded > initial_height
            terminal.locator("#expandTerminal").click()
            expect(terminal.locator("#expandTerminal")).to_have_attribute("aria-pressed", "false")
            assert dock.bounding_box()["height"] < expanded
            handle = page.locator("#terminalResize").bounding_box()
            before_drag = dock.bounding_box()["height"]
            page.mouse.move(handle["x"] + handle["width"] / 2, handle["y"] + 4)
            page.mouse.down()
            page.mouse.move(handle["x"] + handle["width"] / 2, handle["y"] - 30)
            page.mouse.up()
            assert dock.bounding_box()["height"] > before_drag

            terminal.locator("#chooseWorkspace").click()
            expect(terminal.locator("#openTerminal")).to_be_enabled()
            terminal.locator("#openTerminal").click()
            expect(page.locator("body")).to_have_attribute("data-terminal-busy", "true")
            expect(page.locator("body")).to_have_attribute("data-terminal-active", "true")
            expect(terminal.locator("#closeTerminal")).to_be_enabled()
            expect(page.locator("body")).to_have_attribute("data-terminal-busy", "false")
            assert page.evaluate("terminalTestCalls.open.length") == 1
            expect(page.locator("body")).to_have_attribute("data-terminal-active", "true")

            expect(terminal.locator("#terminalEmpty")).not_to_be_visible()
            page.evaluate("terminalTestEmit({id:'session-1',kind:'output',data:btoa('\\r\\nfixture@workspace $ ')})")
            page.screenshot(path=str(PROOF / "terminal-dock-active.png"))
            terminal.locator("#hideTerminal").click()
            expect(page.locator("#terminalDock")).not_to_be_visible()
            assert page.evaluate("terminalTestCalls.close.length") == 0
            expect(page.locator("body")).to_have_attribute("data-terminal-active", "true")
            expect(draft).to_have_value("Hội thoại đang soạn")

            expect(page.locator("#railTerminal")).to_have_attribute("aria-pressed", "false")
            if page.locator("#terminalButton").is_visible():
                page.locator("#terminalButton").click()
            else:
                page.locator("#railTerminal").click()
            expect(terminal.locator("#closeTerminal")).to_be_enabled()
            page.locator("#themeButton").click()
            expected = "dark" if page.locator("body").evaluate("node => node.classList.contains('dark')") else "light"
            expect(terminal.locator("html")).to_have_attribute("data-theme", expected)
            page.screenshot(path=str(PROOF / "terminal-dock-theme.png"))
            if page.locator("#panel-office").is_hidden():
                page.locator("#railOffice").click()
            expect(page.locator("#panel-office")).to_be_visible()
            bounds = dock.bounding_box()
            chat = page.locator("#panel-chat").bounding_box()
            assert bounds["x"] >= chat["x"] and bounds["x"] + bounds["width"] <= chat["x"] + chat["width"] + 1
            assert bounds["y"] >= chat["y"] and bounds["y"] + bounds["height"] <= chat["y"] + chat["height"] + 1
            page.screenshot(path=str(PROOF / "terminal-dock-balanced.png"))
            assert page.evaluate("terminalTestCalls.open.length") == 1

            terminal.locator("#closeTerminal").click()
            expect(terminal.locator("#openTerminal")).to_be_enabled()
            assert page.evaluate("terminalTestCalls.close") == ["session-1"]
            expect(page.locator("body")).to_have_attribute("data-terminal-active", "false")
            expect(page.locator("body")).to_have_attribute("data-terminal-busy", "false")
            expect(terminal.locator("#terminalEmpty")).not_to_be_visible()
            expect(terminal.locator(".xterm-rows")).to_contain_text("before open response")
            assert not errors, errors

            browser.close()

        server.shutdown()

    print("TERMINAL DIALOG PASS: explicit mount, native parent bridge, no auto-launch, hide/reopen retains session, explicit close")


if __name__ == "__main__":
    run()
