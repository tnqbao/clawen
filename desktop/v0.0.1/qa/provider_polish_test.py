"""Focused native shell provider identity/authentication fixture; never launches CLI."""
import functools
import http.server
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from provider_settings_test import MOCK, QuietHandler

ROOT = Path(__file__).resolve().parents[1]
AUTH_FIXTURE = MOCK + """
if (window.parent===window) {
window.__providerTestMode='existing';
window.__authCalls=[];
window.go.main.Runtime.CheckProviderAuthentication=async id=>{
  __authCalls.push(id);
  return {id,name:'Codex',installed:true,enabled:true,executablePath:'/usr/bin/codex',
          source:'path',authStatus:'authenticated'};
};
}
"""

def run():
    handler = functools.partial(QuietHandler, directory=ROOT / "frontend")
    server = http.server.HTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"])
            page = browser.new_page(viewport={"width":1440,"height":850})
            page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            # This test isolates the actual shell, not the separate office renderer.
            page.route("**/office/**", lambda route: route.fulfill(status=200, content_type="text/html", body=""))
            page.add_init_script(AUTH_FIXTURE)
            page.goto("http://127.0.0.1:%d/" % server.server_port)
            page.wait_for_function("providerTest.calls.ready > 0")
            page.locator("#settingsBottom").click()
            page.locator("[data-section=providers]").click()
            dialog = page.locator("#providerSettingsPage")
            card = dialog.locator('[data-provider="codex"]')
            expect(card).to_contain_text("Đã phát hiện CLI")
            expect(card).to_contain_text("Chưa kiểm tra đăng nhập")
            expect(card.locator(".provider-icon")).to_have_attribute("src", "provider-icons/codex.svg")
            expect(dialog.locator('[data-provider="claude"] [data-auth-provider]')).to_be_disabled()
            assert page.evaluate("__authCalls.length") == 0
            card.locator("[data-auth-provider]").click()
            expect(card).to_contain_text("CLI báo đã đăng nhập")
            assert page.evaluate("__authCalls") == ["codex"]
            assert page.evaluate("providerTest.calls.send") == 0
            assert not errors, errors
            browser.close()
        print("PASS provider marks, distinct CLI detection/auth, explicit local fixture check, zero send")
    finally:
        server.shutdown()
        server.server_close()

if __name__ == "__main__":
    run()
