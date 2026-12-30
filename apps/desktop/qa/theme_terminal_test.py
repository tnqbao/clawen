"""Verify persistent palettes, accessible chat colors and terminal workspace context."""

import functools
import http.server
import os
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from project_sidebar_test import PROJECTS
from runtime_chat_test import FIXTURE, Handler, ROOT
from workspace_ux_test import POPULATED

TERMINAL = r"""
if (window === window.top) {
    const { EventsOn } = window.runtime;
    let onTerminal;
    const records = { opened: [], written: [], resized: [], closed: [] };
    window.themeTerminal = records;
    window.runtime.EventsOn = (topic, handler) => {
        if (topic !== 'clawen:terminal') return EventsOn(topic, handler);
        onTerminal = handler;
        return () => { onTerminal = undefined; };
    };
    const home = ['C:', 'Users', 'Fixture'].join(String.fromCharCode(92));
    const locations = { '': home, 'workspace-a': '/fixture/project/source', 'workspace-b': '/fixture/standalone' };
    const open = async (cwd, cols, rows) => {
        const id = 'qa-term-' + (records.opened.length + 1);
        records.opened.push({ id, cwd, cols, rows });
        onTerminal?.({ id, kind: 'output', data: btoa('Clawen QA local shell\r\n' + cwd + '> ') });
        return { id, cwd };
    };
    Object.assign(window.go.main.Runtime, {
        TerminalStartDirectory: async id => {
            if (!(id in locations)) throw new Error('Invalid workspace');
            return locations[id];
        },
        OpenContextTerminal: (id, cols, rows) => open(locations[id], cols, rows),
        OpenTerminal: open,
        WriteTerminal: async (id, data) => records.written.push({ id, data }),
        ResizeTerminal: async (id, cols, rows) => records.resized.push({ id, cols, rows }),
        CloseTerminal: async id => {
            records.closed.push(id);
            onTerminal?.({ id, kind: 'exit', exitCode: 0 });
        },
    });
}
"""

THEMES = {
    "light": ("rgb(38, 38, 38)", "rgb(241, 241, 239)", "rgb(252, 252, 251)"),
    "dark": ("rgb(233, 233, 231)", "rgb(28, 28, 28)", "rgb(27, 27, 27)"),
    "dracula": ("rgb(248, 248, 242)", "rgb(33, 34, 44)", "rgb(32, 33, 43)"),
}
PROOF_DIR = os.environ.get("CLAWEN_THEME_PROOF_DIR")


def screenshot(page, name):
    if not PROOF_DIR:
        return
    directory = Path(PROOF_DIR)
    directory.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(directory / name))


def assert_colors(page, mode):
    foreground, code_background, _terminal_background = THEMES[mode]
    content = page.locator(".agent-message .runtime-content").first
    block = page.locator(".runtime-code-block").first
    assert content.evaluate("node => getComputedStyle(node).color") == foreground
    assert block.evaluate("node => getComputedStyle(node).backgroundColor") == code_background
    contrast = block.evaluate(r"""node => {
        function lum(css) {
            const values = css.match(/\d+/g).map(Number).slice(0, 3).map(value => {
                const s = value / 255;
                return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
            });
            return values[0] * .2126 + values[1] * .7152 + values[2] * .0722;
        }
        const colors = [lum(getComputedStyle(node).backgroundColor), lum(getComputedStyle(node.querySelector('code')).color)];
        return (Math.max(...colors) + .05) / (Math.min(...colors) + .05);
    }""")
    assert contrast >= 4.5, (mode, contrast)


def select_theme(page, mode):
    page.locator("#settingsBottom").click()
    settings = page.locator("#providerSettingsPage")
    settings.locator("[data-section=appearance]").click()
    choices = settings.locator(".settings-theme")
    expect(choices).to_have_count(3)
    choice = choices.filter(has=page.locator(f'[data-theme="{mode}"]'))
    choice.click()
    expect(choice).to_have_attribute("aria-pressed", "true")
    expect(choice).to_be_focused()
    expect(page.locator("html")).to_have_attribute("data-theme", mode)
    assert settings.evaluate("node => node.scrollWidth <= node.clientWidth + 1")
    screenshot(page, f"appearance-{mode}-{page.viewport_size['width']}.png")
    page.locator("#settingsBack").click()
    assert_colors(page, mode)


def run():
    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend")
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"]
            )
            for viewport in ({"width": 1440, "height": 850}, {"width": 390, "height": 844}):
                page = browser.new_page(viewport=viewport)
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.route("**/office/**", lambda route: route.fulfill(status=200, content_type="text/html", body=""))
                page.add_init_script("if(window === window.top) {" + POPULATED + "}\n" + FIXTURE + PROJECTS + TERMINAL)
                page.goto(f"http://127.0.0.1:{server.server_port}/")
                expect(page.locator(".runtime-code-block")).to_be_visible()
                expect(page.locator("html")).to_have_attribute("data-theme", "light")
                assert_colors(page, "light")

                assert page.evaluate("themeTerminal.opened.length") == 0
                page.locator("#railTerminal").click()
                terminal = page.frame_locator("#terminalFrame")
                expect(terminal.locator("#workspacePath")).to_have_text("Home")
                expect(terminal.locator(".xterm-rows")).to_contain_text("Clawen QA local shell")
                expect(terminal.locator("#openTerminal")).to_be_hidden()
                assert page.evaluate("themeTerminal.opened.length") == 1
                assert page.evaluate("themeTerminal.opened[0].cwd") == r"C:\Users\Fixture"
                assert page.evaluate("themeTerminal.opened[0].cols") >= 35

                for mode in ("dark", "dracula", "light", "dracula"):
                    select_theme(page, mode)
                    expect(terminal.locator("html")).to_have_attribute("data-theme", mode)
                    canvas_color = terminal.locator("html").evaluate("node => getComputedStyle(node).backgroundColor")
                    assert canvas_color == THEMES[mode][2]
                    expect(terminal.locator(".xterm-rows")).to_contain_text("Clawen QA local shell")
                    assert page.evaluate("themeTerminal.opened.length") == 1
                    assert page.evaluate("themeTerminal.closed.length") == 0
                screenshot(page, f"terminal-dracula-{viewport['width']}.png")

                terminal.locator(".xterm-helper-textarea").focus()
                page.keyboard.type("echo ready")
                page.keyboard.press("Enter")
                page.wait_for_function("themeTerminal.written.map(x=>x.data).join('') === 'echo ready\\r'")
                resize_count = page.evaluate("themeTerminal.resized.length")
                terminal.locator("#expandTerminal").click()
                page.wait_for_function("current => themeTerminal.resized.length > current", arg=resize_count)
                terminal.locator("#closeTerminal").click()
                expect(terminal.locator("#openTerminal")).to_be_enabled()

                if viewport["width"] == 1440:
                    page.locator("[data-project-id=project-a] [data-action=project-new-chat]").first.click()
                    expect(terminal.locator("#workspacePath")).to_have_text("/fixture/project/source")
                    assert page.evaluate("themeTerminal.opened.length") == 1
                    terminal.locator("#hideTerminal").click()
                    page.locator("#railTerminal").click()
                    expect(terminal.locator("#openTerminal")).to_be_enabled()
                    assert page.evaluate("themeTerminal.opened.length") == 1
                    terminal.locator("#openTerminal").click()
                    expect(terminal.locator(".xterm-rows")).to_contain_text("/fixture/project/source")
                    assert page.evaluate("themeTerminal.opened[1].cwd") == "/fixture/project/source"
                    terminal.locator("#closeTerminal").click()

                page.reload()
                expect(page.locator("html")).to_have_attribute("data-theme", "dracula")
                assert page.evaluate("localStorage.getItem('clawen.ui.theme')") == "dracula"
                assert page.evaluate("themeTerminal.opened.length") == 0
                assert not errors, errors
                print(f"PASS {viewport['width']}: themes across shell, code and active terminal, contrast, input, resize, reload")
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run()
