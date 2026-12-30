"""Browser fixture for native provider settings and first-run onboarding.

Run on the integrated desktop tree after npm run build. The fixture never
launches a provider or accesses a real user configuration.
"""
import functools
import http.server
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"

MOCK = """
(() => {
    if (window.parent !== window) return;

    const key = "clawen-test-provider-settings";
    const defaults = [
        {id:"codex",name:"Codex",enabled:true,installed:true,executablePath:"C:/Program Files/WindowsApps/OpenAI.Codex_fixture/app/resources/codex.exe",source:"desktop-app"},
        {id:"claude",name:"Claude Code",enabled:false,installed:false,executablePath:"",source:"path"}
    ];
    let settings = JSON.parse(localStorage.getItem(key) || "null") || defaults;
    let pickedPath = "";
    let approvedPath = "";
    let rejectSave = false;
    const calls = {list:0,pick:[],save:[],changed:0,send:0,ready:0};
    const callbacks = new Map();

    window.providerTest = {
        calls,
        choose(path) { pickedPath = path; },
        reject() { rejectSave = true; },
        updateInstalled(id, installed) {
            settings = settings.map(p => p.id === id ? {
                ...p, installed, executablePath: installed ? "/usr/bin/" + id : ""
            } : p);
            localStorage.setItem(key, JSON.stringify(settings));
        }
    };

    window.addEventListener("clawen:providers-changed", () => calls.changed++);
    window.addEventListener("clawen:runtime-ready", () => calls.ready++);
    window.runtime = {
        EventsOn(name, cb) { callbacks.set(name,cb); return () => callbacks.delete(name); }
    };
    window.go = {main:{Runtime:{
        async ListAgents() { return [{id:'black',name:'Minh',avatar:'black',purpose:'Planner',persona:'',provider:'codex',permissionMode:'read-only',legacy:true}]; },
        async ListProjects() { return []; },
        async ListWorkspaces() { return []; },
        async ListProviders() { return settings.map(({id,name,installed,enabled}) => ({id,name,installed,enabled})); },
        async ListSessions() {
            if (window.__providerTestMode === 'failure') throw new Error("Fixture startup failure");
            if (window.__providerTestMode === 'pending') await new Promise(resolve => providerTest.releaseStartup = resolve);
            if (window.__providerTestMode === 'existing') return [{
                id:'existing-session',agentId:'black',provider:'codex',workingDir:'/tmp/workspace',
                title:'Existing conversation',providerSessionId:'',status:'idle',
                createdAt:"2026-01-01T00:00:00Z",updatedAt:"2026-01-01T00:00:00Z"
            }];
            return [];
        },
        async ListMessages() { return []; },
        async Send() { calls.send++; throw new Error("Unexpected live provider call"); },
        async ListProviderSettings() { calls.list++; return structuredClone(settings); },
        async PickProviderExecutable(id) {
            calls.pick.push(id);
            approvedPath = pickedPath || approvedPath;
            return pickedPath;
        },
        async ConfigureProvider(input) {
            calls.save.push(structuredClone(input));
            if (rejectSave) {
                rejectSave = false;
                throw new Error("Executable không hợp lệ");
            }

            const previous = settings.find(p => p.id === input.id);
            if (input.executablePath && input.executablePath !== approvedPath &&
                input.executablePath !== previous.executablePath) throw new Error("Path not authorized");
            const updated = {
                ...previous, enabled:input.enabled,
                source:input.executablePath ? "custom" : input.id === "codex" ? "desktop-app" : "path",
                executablePath:input.executablePath || (input.id === "codex" ? defaults[0].executablePath : ""),
                installed:!!input.executablePath || input.id === "codex"
            };
            settings = settings.map(p => p.id === input.id ? updated : p);
            localStorage.setItem(key, JSON.stringify(settings));
            return updated;
        }
    }}};
})();
"""

AGENTS = [
    {"id": "black", "name": "Minh", "role": "Planner"},
    {"id": "orange", "name": "Cam", "role": "Developer"},
    {"id": "cat4", "name": "Mướp", "role": "Reviewer"},
    {"id": "calico", "name": "Tam thể", "role": "Designer"},
    {"id": "cat5", "name": "Siamese", "role": "Research"},
    {"id": "cat6", "name": "Trắng", "role": "Assistant"},
]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionResetError):
            # Closing the browser can interrupt an unfinished asset request.
            pass


def mount(page):
    # The layout PR owns shell wiring. Mount the exact same modules in the
    # independent fixture if the integration has not linked them yet.
    page.evaluate("""async agents => {
        window.__providerSettingsIntegrated = !!document.querySelector('link[href="provider-settings.css"]');
        for (const name of ['provider-settings.css','onboarding.css']) {
            if (document.querySelector('link[href="' + name + '"]')) continue;

            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = name;
            document.head.append(link);
        }
        const {installProviderSettings} = await import('./provider-settings.js');
        const {installOnboarding} = await import('./onboarding.js');
        installOnboarding(installProviderSettings(), agents);
    }""", AGENTS)


def startup(page, ready=True, has_sessions=False):
    if page.evaluate("window.__providerSettingsIntegrated"):
        page.wait_for_function("providerTest.calls.ready > 0")
        expect(page.locator(".setup-loading")).to_have_count(0)
        return

    page.evaluate("window.dispatchEvent(new Event('clawen:runtime-starting'))")
    expect(page.locator(".setup-loading")).to_be_visible()
    page.evaluate("""detail => window.dispatchEvent(new CustomEvent(
        'clawen:runtime-ready', {detail}
    ))""", {"ready": ready, "hasSessions": has_sessions})
    expect(page.locator(".setup-loading")).to_have_count(0)


def open_settings(page):
    if page.evaluate("window.__providerSettingsIntegrated"):
        page.locator("#settingsBottom").click()
        expect(page.locator("#providerSettingsPage")).to_be_visible()
        page.locator('[data-section=providers]').click()
        return

    page.evaluate("""window.dispatchEvent(new CustomEvent('clawen:open-settings',
        {detail:{section:'providers'}}))""")
    expect(page.locator("#providerSettingsPage")).to_be_visible()


def verify_settings(page):
    dialog = page.locator("#providerSettingsPage")
    codex = dialog.locator('.provider-card[data-provider="codex"]')
    claude = dialog.locator('.provider-card[data-provider="claude"]')
    expect(codex).to_contain_text("Đã phát hiện CLI")
    expect(codex).to_contain_text("Đi kèm ứng dụng desktop")
    expect(claude).to_contain_text("Đã tắt")
    expect(dialog.locator(".provider-card")).to_have_count(2)

    page.evaluate("document.body.classList.remove('dark')")
    page.screenshot(path=str(ROOT / "qa/provider-settings-light.png"))
    page.evaluate("document.body.classList.add('dark')")
    page.screenshot(path=str(ROOT / "qa/provider-settings-dark.png"))
    page.evaluate("document.body.classList.remove('dark')")

    # Catalog entry, native picker cancellation, custom selection and save.
    dialog.locator(".provider-catalog summary").click()
    dialog.locator(".provider-catalog-option").filter(has_text="Claude Code").click()
    expect(dialog.locator("#providerEnabled")).to_be_checked()
    page.screenshot(path=str(ROOT / "qa/provider-settings-editor.png"))

    dialog.locator("#providerPickExecutable").click()
    expect(dialog.locator("#providerExecutablePath")).to_contain_text("Tự động phát hiện")
    assert page.evaluate("providerTest.calls.save.length") == 0

    page.evaluate("providerTest.choose('/opt/claude/bin/claude')")
    dialog.locator("#providerPickExecutable").click()
    expect(dialog.locator("#providerExecutablePath")).to_have_text("/opt/claude/bin/claude")
    assert page.evaluate("providerTest.calls.save.length") == 0
    dialog.locator("#providerSave").click()
    expect(claude).to_contain_text("Đã phát hiện CLI")
    expect(claude).to_contain_text("Đường dẫn tùy chỉnh")

    # A disabled provider remains physically installed, but is not ready.
    codex.get_by_role("button", name="Cấu hình").click()
    dialog.locator("#providerEnabled").uncheck()
    dialog.locator("#providerSave").click()
    expect(codex).to_contain_text("Đã tắt")
    assert page.evaluate("providerTest.calls.save.at(-1)") == {
        "id": "codex", "enabled": False, "executablePath": ""
    }

    # Failed backend save leaves the editor open, then reset PATH explicitly.
    claude.get_by_role("button", name="Cấu hình").click()
    dialog.locator("#providerResetPath").click()
    page.evaluate("providerTest.reject()")
    dialog.locator("#providerSave").click()
    expect(dialog.locator(".setup-notice")).to_have_text("Executable không hợp lệ")
    expect(dialog.locator(".provider-editor")).to_be_visible()
    dialog.locator("#providerSave").click()
    expect(claude).to_contain_text("Chưa tìm thấy CLI")
    expect(claude.locator(".provider-card-path")).to_have_text("Không tìm thấy executable")
    expect(dialog.locator(".provider-list-toolbar")).to_contain_text("0 CLI được phát hiện")
    expect(codex.locator(".setup-badge")).to_have_attribute("data-state", "disabled")
    expect(claude.locator(".setup-badge")).to_have_attribute("data-state", "missing")

    changed = page.evaluate("providerTest.calls.changed")
    page.evaluate("providerTest.updateInstalled('claude',true)")
    dialog.get_by_role("button", name="Làm mới").click()
    expect(claude).to_contain_text("Đã phát hiện CLI")
    expect(claude.locator(".provider-card-path")).to_have_text("/usr/bin/claude")
    expect(dialog.locator(".provider-list-toolbar")).to_contain_text("1 CLI được phát hiện")
    assert page.evaluate("providerTest.calls.changed") > changed

    dialog.get_by_role("button", name="Giới thiệu").click()
    expect(dialog).to_contain_text("Dữ liệu trên máy")
    page.keyboard.press("Escape")
    expect(dialog).not_to_be_visible()
    assert page.evaluate("providerTest.calls.send") == 0


def page_with_fixture(browser, url, reduced_motion="no-preference", native=True, mode="new"):
    page = browser.new_page(viewport={"width": 1440, "height": 850}, reduced_motion=reduced_motion)
    page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    if native:
        page.add_init_script(f"window.__providerTestMode = '{mode}';\n" + MOCK)

    page.goto(url, wait_until="domcontentloaded")
    mount(page)
    return page, errors


def verify_onboarding(page):
    startup(page)
    dialog = page.locator("#onboardingDialog")
    expect(dialog).to_be_visible()
    expect(dialog.locator(".onboarding-mascot")).to_have_count(6)

    page.wait_for_function("""() => Array.from(document.querySelectorAll(
        '#onboardingDialog .setup-mascot img'
    )).every(img => img.complete && img.naturalWidth > 0 && img.currentSrc.includes('/onboarding/'))""")
    page.screenshot(path=str(ROOT / "qa/onboarding-first-launch.png"))
    dialog.locator("#onboardingConfigure").click()
    expect(dialog).to_have_count(0)
    expect(page.locator("#providerSettingsPage")).to_be_visible()
    assert page.evaluate("localStorage.getItem('clawen.setup.completed.v1')") == "true"


def verify_no_repeat(page):
    page.reload(wait_until="domcontentloaded")
    mount(page)
    startup(page)
    expect(page.locator("#onboardingDialog")).to_have_count(0)

    open_settings(page)
    expect(page.locator('.provider-card[data-provider="codex"]')).to_contain_text("Đã tắt")
    expect(page.locator('.provider-card[data-provider="claude"]')).to_contain_text("Đã phát hiện CLI")
    page.screenshot(path=str(ROOT / "qa/provider-settings-gear-dark.png"))
    page.keyboard.press("Escape")


def run():
    handler = functools.partial(QuietHandler, directory=str(FRONTEND))

    with http.server.HTTPServer(("127.0.0.1", 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"

        with sync_playwright() as runner:
            browser = runner.chromium.launch(headless=True, args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])

            page, errors = page_with_fixture(browser, url)
            verify_onboarding(page)
            verify_settings(page)
            verify_no_repeat(page)
            assert not errors, errors
            page.close()

            page, errors = page_with_fixture(browser, url, mode="pending")
            if page.evaluate("window.__providerSettingsIntegrated"):
                expect(page.locator(".setup-loading")).to_be_visible()
                page.wait_for_function("providerTest.releaseStartup !== undefined")
                page.screenshot(path=str(ROOT / "qa/startup-loading.png"))
                page.evaluate("providerTest.releaseStartup()")
                startup(page)
                expect(page.locator("#onboardingDialog")).to_be_visible()
                assert not errors, errors
            page.close()

            page, errors = page_with_fixture(browser, url, reduced_motion="reduce")
            startup(page)
            dialog = page.locator("#onboardingDialog")
            expect(dialog).to_be_visible()
            page.wait_for_function("""() => Array.from(document.querySelectorAll(
                '#onboardingDialog .setup-mascot img'
            )).every(img => img.complete && img.naturalWidth > 0 && img.currentSrc.includes('/avatars/'))""")
            dialog.locator("#onboardingSkip").click()
            expect(dialog).to_have_count(0)
            assert page.evaluate("localStorage.getItem('clawen.setup.completed.v1')") == "true"
            assert not errors, errors
            page.close()

            page, errors = page_with_fixture(browser, url, mode="failure")
            startup(page, ready=False)
            expect(page.locator("#onboardingDialog")).to_have_count(0)
            assert not errors, errors
            page.close()

            page, errors = page_with_fixture(browser, url, mode="existing")
            startup(page, has_sessions=True)
            expect(page.locator("#onboardingDialog")).to_have_count(0)
            assert page.evaluate("localStorage.getItem('clawen.setup.completed.v1')") == "true"
            assert not errors, errors
            page.close()

            page, errors = page_with_fixture(browser, url, native=False)
            page.evaluate("window.dispatchEvent(new Event('clawen:runtime-starting'))")
            expect(page.locator(".setup-loading")).to_have_count(0)
            open_settings(page)
            expect(page.locator("#providerSettingsPage")).to_contain_text("Chưa kết nối desktop")
            expect(page.locator(".provider-card")).to_have_count(0)
            expect(page.locator(".provider-catalog summary")).to_have_attribute("aria-disabled", "true")
            page.keyboard.press("Escape")
            expect(page.locator("#providerSettingsPage")).not_to_be_visible()
            assert not errors, errors

            browser.close()

        server.shutdown()

    print("PROVIDER + ONBOARDING PASS: supported catalog, picker cancel/setup/reset, persistence, availability, failure, keyboard close, first run, skip, reduced motion and static preview")


if __name__ == "__main__":
    run()
