"""Exercise the actual compiled roster controls against the Wails API contract."""
import functools
import http.server
import os
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = """
async () => {
    const { installRosterControls } = await import('/roster-dialog.js');
    const agents = [], projects = [], workspaces = [];
    const data = { agents, projects, workspaces, picked: 0, changed: 0 };
    window.rosterFixture = data;
    const now = () => new Date().toISOString();
    const record = (id, input) => ({ id, ...input, legacy: false, createdAt: now(), updatedAt: now() });
    const edit = (list,id,input) => Object.assign(list.find(item => item.id === id), input);
    const remove = (list,id) => list.splice(list.findIndex(item => item.id === id),1);
    const open = event => data[event.type] = event.detail;
    window.addEventListener('clawen:agent-open', open);
    window.addEventListener('clawen:workspace-open', open);
    window.addEventListener('clawen:roster-changed', () => data.changed++);
    installRosterControls({
        ListAgents: async () => agents,
        CreateAgent: async input => { const item=record('real-agent',input); agents.push(item); return item; },
        UpdateAgent: async (id,input) => edit(agents,id,input),
        DeleteAgent: async id => remove(agents,id),
        ListProjects: async () => projects,
        CreateProject: async input => {
            const item=record('project-1',input); projects.push(item);
            workspaces.push(record('root-folder',{name:'Root',path:input.rootDir,projectId:item.id}));
            return item;
        },
        UpdateProject: async (id,input) => edit(projects,id,input),
        DeleteProject: async id => remove(projects,id),
        ListWorkspaces: async () => workspaces,
        CreateWorkspace: async input => {
            const item=record('standalone-folder',input); workspaces.push(item); return item;
        },
        UpdateWorkspace: async (id,input) => edit(workspaces,id,input),
        DeleteWorkspace: async id => remove(workspaces,id),
        PickWorkspace: async () => '/fixture/folder-'+(++data.picked),
    });
}
"""


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/__roster_test__":
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(b"""<!doctype html><html><head><link rel="stylesheet" href="/shell.css">
<link rel="stylesheet" href="/runtime-chat.css"></head><body class="runtime-live"></body></html>""")
            return
        super().do_GET()

    def log_message(self, *_args):
        pass


def open_dialog(page, name):
    page.evaluate("(name) => dispatchEvent(new CustomEvent(name))", name)
    return page.locator(".roster-dialog[open]")


def test_dialog(page, language):
    def label(english, vietnamese):
        return vietnamese if language == "vi" else english

    if language == "vi":
        page.evaluate("localStorage.setItem('clawen.ui.language.v1','vi')")

    page.evaluate(FIXTURE)
    dialog = open_dialog(page, "clawen:manage-agents")
    expect(dialog.get_by_text(label("No AI agents yet.", "Chưa có AI agent."), exact=False)).to_be_visible()
    dialog.get_by_role("button", name=label("Create AI agent", "Tạo AI agent"), exact=True).click()
    expect(dialog).to_have_class("roster-dialog roster-agent-editor")
    expect(dialog.get_by_role("heading")).to_have_text(label("Create AI agent", "Tạo AI agent"))
    expect(dialog.get_by_text(label("Read-only access", "Quyền chỉ đọc"))).to_be_visible()
    expect(dialog.get_by_role("button", name=label("Black cat", "Mèo đen"), exact=True)).to_have_attribute("aria-pressed", "true")
    expect(dialog.get_by_role("button", name=label("Orange cat", "Mèo cam"), exact=True)).to_have_attribute("aria-pressed", "false")
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth+1")
    if target := os.environ.get("CLAWEN_ROSTER_QA_SCREENSHOTS"):
        dialog.screenshot(path=f"{target}/create-agent-{language}.png")
    dialog.get_by_label(label("AI agent name", "Tên AI agent")).fill("Actual <bot>")
    orange = dialog.get_by_role("button", name=label("Orange cat", "Mèo cam"), exact=True)
    orange.click()
    expect(orange).to_have_attribute("aria-pressed", "true")
    expect(dialog.get_by_role("button", name=label("Black cat", "Mèo đen"), exact=True)).to_have_attribute("aria-pressed", "false")
    dialog.get_by_label(label("Purpose", "Mục đích")).fill("Code review")
    dialog.get_by_label(label("Persona / working style", "Persona / phong cách làm việc")).fill("Concise")
    dialog.get_by_label("Provider", exact=True).select_option("codex")
    dialog.get_by_role("button", name=label("Create agent", "Tạo agent"), exact=True).click()
    expect(dialog.get_by_text("Actual <bot>", exact=True)).to_be_visible()
    assert page.evaluate("rosterFixture.agents[0].avatar") == "orange"
    assert page.evaluate("rosterFixture.agents[0].permissionMode") == "read-only"

    dialog.get_by_role("button", name=label("Edit", "Sửa"), exact=True).click()
    dialog.get_by_label(label("AI agent name", "Tên AI agent")).fill("Renamed bot")
    dialog.get_by_role("button", name=label("Save changes", "Lưu thay đổi"), exact=True).click()
    expect(dialog.get_by_text("Renamed bot", exact=True)).to_be_visible()
    dialog.get_by_role("button", name=label("Open conversation", "Mở hội thoại"), exact=True).click()
    expect(dialog).to_have_count(0)
    assert page.evaluate("rosterFixture['clawen:agent-open'].id") == "real-agent"

    dialog = open_dialog(page, "clawen:manage-projects")
    dialog.get_by_role("button", name=label("Create project", "Tạo dự án"), exact=True).click()
    dialog.get_by_label(label("Project name", "Tên dự án")).fill("Local project")
    path = dialog.locator('input[readonly]')
    expect(path).to_have_value("")
    dialog.get_by_role("button", name=label("Save", "Lưu"), exact=True).click()
    expect(dialog.get_by_role("alert")).to_have_text(label("Choose a project folder.", "Hãy chọn thư mục project."))
    dialog.get_by_role("button", name=label("Choose folder…", "Chọn thư mục…")).click()
    expect(path).to_have_value("/fixture/folder-1")
    dialog.get_by_role("button", name=label("Save", "Lưu"), exact=True).click()
    expect(dialog.get_by_text("Local project", exact=True)).to_be_visible()
    expect(dialog.get_by_text("Root", exact=True)).to_be_visible()
    dialog.get_by_role("button", name=label("Close", "Đóng"), exact=True).click()

    dialog = open_dialog(page, "clawen:choose-workspace")
    dialog.get_by_role("button", name=label("Open", "Mở"), exact=True).click()
    expect(dialog).to_have_count(0)
    assert page.evaluate("rosterFixture['clawen:workspace-open'].id") == "root-folder"

    dialog = open_dialog(page, "clawen:choose-workspace")
    dialog.get_by_role("button", name=label("Add folder", "Thêm thư mục"), exact=True).click()
    dialog.get_by_label(label("Workspace name", "Tên workspace")).fill("Independent")
    dialog.get_by_role("button", name=label("Choose folder…", "Chọn thư mục…")).click()
    expect(dialog.locator("input[readonly]")).to_have_value("/fixture/folder-2")
    dialog.get_by_role("button", name=label("Save", "Lưu"), exact=True).click()
    expect(dialog).to_have_count(0)
    selected = page.evaluate("rosterFixture['clawen:workspace-open']")
    assert selected == {"id": "standalone-folder", "path": "/fixture/folder-2", "projectId": "", "coordinator": None}

    dialog = open_dialog(page, "clawen:manage-agents")
    dialog.get_by_role("button", name=label("Delete", "Xóa"), exact=True).click()
    expect(dialog.get_by_text(label("Local files", "Tệp trên máy"), exact=False)).to_be_visible()
    dialog.get_by_role("button", name=label("Confirm deletion", "Xác nhận xóa")).click()
    expect(dialog.get_by_text(label("No AI agents yet.", "Chưa có AI agent."), exact=False)).to_be_visible()
    assert page.evaluate("rosterFixture.changed") == 5

    # Onboarding uses the same chosen locale, independent of provider settings.
    page.evaluate("""async () => {
        const {installOnboarding} = await import('/onboarding.js');
        installOnboarding({connected: true, open() {}}, []);
        dispatchEvent(new Event('clawen:runtime-starting'));
    }""")
    expect(page.locator(".setup-loading")).to_contain_text(label("Loading workspace…", "Đang tải workspace…"))
    page.evaluate("""dispatchEvent(new CustomEvent('clawen:runtime-ready', {
        detail: {ready: true, hasSessions: false}
    }))""")
    welcome = page.locator("#onboardingDialog")
    expect(welcome.get_by_role("heading")).to_have_text(label("Welcome to Clawen", "Chào mừng đến Clawen"))
    expect(welcome.locator("#onboardingConfigure")).to_have_text(label("Set up providers", "Thiết lập provider"))
    welcome.get_by_role("button", name=label("Skip", "Bỏ qua")).click()
    expect(welcome).to_have_count(0)
    assert page.evaluate("localStorage.getItem('clawen.setup.completed.v1')") == "true"


def main():
    handler = functools.partial(Handler, directory=str(ROOT / "frontend"))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            for language in ("en", "vi"):
                viewport = {"width": 390, "height": 740} if language == "vi" else {"width": 1440, "height": 900}
                page = browser.new_page(viewport=viewport)
                page.set_default_timeout(6000)
                page.on("pageerror", lambda error: print("PAGE ERROR:", error, flush=True))
                page.goto(f"http://127.0.0.1:{server.server_port}/__roster_test__")
                test_dialog(page, language)
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print("ROSTER DIALOG AND ONBOARDING EN/VI PASS")


if __name__ == "__main__":
    main()
