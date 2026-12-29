"""Browser-level test of the embedded terminal page using a typed Wails mock."""

import functools
import http.server
import pathlib
import threading

from playwright.sync_api import sync_playwright, expect

FRONTEND = pathlib.Path(__file__).resolve().parents[1] / "frontend"

MOCK = """
() => {
  const handlers = new Map();
  const calls = { open: [], input: [], resize: [], close: [] };
  let nextID = 0;

  window.terminalTestCalls = calls;
  window.runtime = {
    EventsOn(topic, cb) {
      handlers.set(topic, cb);
      return () => handlers.delete(topic);
    }
  };

  const emit = (event) => handlers.get("clawen:terminal")?.(event);
  window.terminalTestEmit = emit;

  window.go = { main: { Runtime: {
    async PickWorkspace() { return "/tmp/user-chosen-workspace"; },
    async OpenTerminal(cwd, cols, rows) {
      const id = "session-" + (++nextID);
      calls.open.push({ cwd, cols, rows, id });
      emit({ id, kind: "output", data: btoa("before open response") });
      await new Promise(resolve => setTimeout(resolve, window.__terminalOpenDelay ?? 40));
      return { id, cwd, shell: "Windows PowerShell" };
    },
    async WriteTerminal(id, data) { calls.input.push({ id, data }); },
    async ResizeTerminal(id, cols, rows) { calls.resize.push({ id, cols, rows }); },
    async CloseTerminal(id) {
      calls.close.push(id);
      emit({ id, kind: "exit", exitCode: 0 });
    }
  } } };
}
"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def run():
    handler = functools.partial(QuietHandler, directory=str(FRONTEND))

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/terminal.html"

        with sync_playwright() as runner:
            browser = runner.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"])
            page = browser.new_page(viewport={"width": 900, "height": 600})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(url)
            expect(page.locator("#chooseWorkspace")).to_be_disabled()
            expect(page.locator("#terminalStatus")).to_contain_text("Clawen desktop")
            assert not errors, errors

            page.close()
            for language in ('en', 'vi'):
                page = browser.new_page(viewport={"width": 900, "height": 600})
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.add_init_script(f"localStorage.setItem('clawen.ui.language.v1', '{language}'); ({MOCK})();")
                page.goto(url)

                expect(page.locator("html")).to_have_attribute("lang", language)
                expect(page.locator("#chooseWorkspace")).to_have_attribute("aria-label", "Choose working directory" if language == "en" else "Chọn thư mục làm việc")
                expect(page.locator("#workspacePath")).to_have_text("Choose directory" if language == "en" else "Chọn thư mục")
                expect(page.locator("#terminalEmptyTitle")).to_have_text("Shell is not running" if language == "en" else "Shell chưa chạy")
                expect(page.locator("#chooseWorkspace")).to_be_enabled()
                expect(page.locator("#openTerminal")).to_be_disabled()
                page.locator("#chooseWorkspace").click()
                expect(page.locator("#workspacePath")).to_have_text("/tmp/user-chosen-workspace")
                page.locator("#openTerminal").click()
                expect(page.locator("#closeTerminal")).to_be_enabled()

                # The Go callback can emit output before the OpenTerminal RPC resolves.
                expect(page.locator(".xterm-rows")).to_contain_text("before open response")
                expect(page.locator("#terminalShellName")).to_have_text("Windows PowerShell")
                page.evaluate(r"""terminalTestEmit({
                    id: 'session-1', kind: 'output',
                    data: btoa('\r\n\x1b[32mCOLOR_GREEN\x1b[0m')
                })""")
                green = page.locator(".xterm-rows span").filter(has_text="COLOR_GREEN")
                expect(green).to_have_count(1)
                expect(green).to_have_css("color", "rgb(53, 114, 68)")

                assert page.evaluate("terminalTestCalls.open[0].cwd") == "/tmp/user-chosen-workspace"

                page.locator(".xterm-helper-textarea").focus()
                page.keyboard.type("echo terminal")
                page.keyboard.press("Enter")
                page.wait_for_function("terminalTestCalls.input.map(c => c.data).join('') === 'echo terminal\\r'")
                assert page.evaluate("terminalTestCalls.input.every(x => x.id === 'session-1')")

                initial_resizes = page.evaluate("terminalTestCalls.resize.length")
                page.set_viewport_size({"width": 1120, "height": 700})
                page.wait_for_function(
                    "(count) => terminalTestCalls.resize.length > count",
                    arg=initial_resizes,
                )

                page.locator("#closeTerminal").click()
                expect(page.locator("#terminalStatus")).to_contain_text("Terminal closed." if language == "en" else "Terminal đã đóng.")
                expect(page.locator("#openTerminal")).to_be_enabled()

                page.locator("#openTerminal").click()
                expect(page.locator("#closeTerminal")).to_be_enabled()
                page.evaluate("terminalTestEmit({id:'session-1',kind:'exit',exitCode:3})")
                expect(page.locator("#closeTerminal")).to_be_enabled()
                page.evaluate("terminalTestEmit({id:'session-2',kind:'exit',exitCode:7})")
                expect(page.locator("#terminalStatus")).to_contain_text("exit code 7" if language == "en" else "mã 7")
                expect(page.locator("#closeTerminal")).to_be_disabled()
                assert not errors, errors
                page.close()

            browser.close()

        server.shutdown()

    print("TERMINAL UI PASS: disabled static preview, explicit workspace/open, early output, input, resize, close, reopen, isolated exit")


if __name__ == "__main__":
    run()
