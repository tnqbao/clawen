"""Compact composer controls and terminal toolbar retain semantics and hit targets."""

import functools
import http.server
import os
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from project_sidebar_test import PROJECTS
from runtime_chat_test import FIXTURE, Handler, ROOT
from theme_terminal_test import TERMINAL


def assert_controls(containers):
    for container in containers:
        result = container.evaluate("""root => {
            const bounds = root.getBoundingClientRect();
            const nodes = [...root.querySelectorAll('button,summary')].filter(
                node => node.getBoundingClientRect().width && !node.closest('.pane-options')
            );
            return nodes.map(node => {
                const r = node.getBoundingClientRect();
                return {
                    label: node.getAttribute('aria-label') || node.title || node.textContent,
                    width: r.width, height: r.height,
                    contained: r.left >= bounds.left - 2 && r.right <= bounds.right + 2 &&
                        r.top >= bounds.top - 2 && r.bottom <= bounds.bottom + 2,
                };
            });
        }""")
        assert all(item["contained"] and item["width"] >= 28 and item["height"] >= 28 and item["label"]
                   for item in result), result


def run():
    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend")
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"])
            for width, language in [(1440, "en"), (390, "vi"), (386, "en")]:
                page = browser.new_page(viewport={"width": width, "height": 900})
                page.set_default_timeout(7000)
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.route("**/office/**", lambda route: route.fulfill(status=200, content_type="text/html", body=""))
                page.add_init_script("window.addEventListener('clawen:runtime-ready', e=>window.__runtimeReady=e.detail);" + f"localStorage.setItem('clawen.ui.language.v1', '{language}');" + FIXTURE + PROJECTS + TERMINAL)
                page.goto(f"http://127.0.0.1:{server.server_port}/")
                page.wait_for_function("window.__runtimeReady?.ready")
                if page.locator("#onboardingSkip").is_visible():
                    page.locator("#onboardingSkip").click()
                pane = page.locator(".pane-focused")
                pane.locator("[data-action=new-tab]").click()
                setup = pane.locator(".pane-setup")
                expect(setup).to_be_visible()
                expect(pane.locator("[data-part=agent-choice] > span")).to_be_visible()
                expect(pane.locator("[data-part=provider-choice] > span").last).to_be_visible()
                expect(pane.locator("[data-part=workspace-label]")).to_be_visible()
                expect(pane.locator("[data-part=provider-choice] .provider-icon")).to_be_visible()
                expect(pane.locator("[data-part=send]")).to_be_disabled()

                agent = pane.locator("[data-part=agent-choice]")
                agent.click()
                expect(pane.locator("[data-part=agent-options]")).to_be_visible()
                pane.locator("[data-action=pick-agent][data-value=black]").click()

                provider = pane.locator("[data-part=provider-choice]")
                provider.click()
                expect(pane.locator("[data-part=provider-options]")).to_be_visible()
                menu = pane.locator("[data-part=provider-options]").bounding_box()
                pane_bounds = pane.bounding_box()
                assert menu["x"] >= pane_bounds["x"] - 2
                assert menu["x"] + menu["width"] <= pane_bounds["x"] + pane_bounds["width"] + 2
                pane.locator("[data-action=pick-provider][data-value=codex]").click()

                assert page.evaluate("themeTerminal.opened.length") == 0
                page.locator("#railTerminal").click()
                terminal = page.frame_locator("#terminalFrame")
                expect(terminal.locator(".xterm-rows")).to_contain_text("Clawen QA local shell")
                expect(terminal.locator("#openTerminal")).to_be_hidden()
                assert page.evaluate("themeTerminal.opened.length") == 1

                for theme in ["light", "dark", "dracula"]:
                    page.evaluate("(async mode => (await import('./theme.js')).setTheme(mode))", theme)
                    expect(terminal.locator("html")).to_have_attribute("data-theme", theme)
                    assert_controls([pane.locator(".pane-composer-controls"), terminal.locator(".terminal-toolbar")])
                    expect(terminal.locator("#closeTerminal")).to_be_visible()
                    expect(terminal.locator("#clearTerminal")).to_be_visible()
                    if proof := os.environ.get("CLAWEN_TOOLS_PROOF_DIR"):
                        Path(proof).mkdir(parents=True, exist_ok=True)
                        page.screenshot(path=str(Path(proof) / f"composer-terminal-{theme}-{width}.png"))

                terminal.locator("#clearTerminal").click()
                assert page.evaluate("themeTerminal.closed.length") == 0
                terminal.locator("#expandTerminal").click()
                expect(terminal.locator("#expandTerminal")).to_have_attribute("aria-pressed", "true")
                expect(terminal.locator("#expandTerminal .restore-icon")).to_be_visible()
                terminal.locator("#hideTerminal").click()
                expect(page.locator("#terminalDock")).to_be_hidden()
                assert page.evaluate("themeTerminal.closed.length") == 0
                page.locator("#railTerminal").click()
                terminal.locator("#closeTerminal").click()
                expect(terminal.locator("#openTerminal")).to_be_enabled()
                assert page.evaluate("themeTerminal.opened.length") == 1
                assert page.evaluate("themeTerminal.closed.length") == 1
                assert not errors, errors
                print(f"PASS {width}: three themes, composer dropdowns, >=28 px controls, clear/expand/hide/stop", flush=True)
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run()
