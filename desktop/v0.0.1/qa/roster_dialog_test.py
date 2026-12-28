"""Exercise the actual compiled roster controls against the Wails API contract."""
import functools
import http.server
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
            self.wfile.write(b"<!doctype html><html><head></head><body></body></html>")
            return
        super().do_GET()

    def log_message(self, *_args):
        pass


def open_dialog(page, name):
    page.evaluate("(name) => dispatchEvent(new CustomEvent(name))", name)
    return page.locator(".roster-dialog[open]")


def test_dialog(page):
    page.evaluate(FIXTURE)
    dialog = open_dialog(page, "clawen:manage-agents")
    expect(dialog.get_by_text("Chưa có AI agent.", exact=False)).to_be_visible()
    dialog.get_by_role("button", name="Tạo AI agent", exact=True).click()
    dialog.get_by_label("Tên AI agent").fill("Actual <bot>")
    dialog.get_by_role("button", name="orange", exact=True).click()
    dialog.get_by_label("Mục đích").fill("Code review")
    dialog.get_by_label("Persona / phong cách làm việc").fill("Concise")
    dialog.get_by_label("Provider", exact=True).select_option("codex")
    dialog.get_by_role("button", name="Lưu", exact=True).click()
    expect(dialog.get_by_text("Actual <bot>", exact=True)).to_be_visible()
    assert page.evaluate("rosterFixture.agents[0].avatar") == "orange"
    assert page.evaluate("rosterFixture.agents[0].permissionMode") == "read-only"

    dialog.get_by_role("button", name="Sửa", exact=True).click()
    dialog.get_by_label("Tên AI agent").fill("Renamed bot")
    dialog.get_by_role("button", name="Lưu", exact=True).click()
    expect(dialog.get_by_text("Renamed bot", exact=True)).to_be_visible()
    dialog.get_by_role("button", name="Mở hội thoại", exact=True).click()
    expect(dialog).to_have_count(0)
    assert page.evaluate("rosterFixture['clawen:agent-open'].id") == "real-agent"

    dialog = open_dialog(page, "clawen:manage-projects")
    dialog.get_by_role("button", name="Tạo dự án", exact=True).click()
    dialog.get_by_label("Tên dự án").fill("Local project")
    path = dialog.locator('input[readonly]')
    expect(path).to_have_value("")
    dialog.get_by_role("button", name="Chọn thư mục…").click()
    expect(path).to_have_value("/fixture/folder-1")
    dialog.get_by_role("button", name="Lưu", exact=True).click()
    expect(dialog.get_by_text("Local project", exact=True)).to_be_visible()
    expect(dialog.get_by_text("Root", exact=True)).to_be_visible()
    dialog.get_by_role("button", name="Đóng", exact=True).click()

    dialog = open_dialog(page, "clawen:choose-workspace")
    dialog.get_by_role("button", name="Mở", exact=True).click()
    expect(dialog).to_have_count(0)
    assert page.evaluate("rosterFixture['clawen:workspace-open'].id") == "root-folder"

    dialog = open_dialog(page, "clawen:choose-workspace")
    dialog.get_by_role("button", name="Thêm thư mục", exact=True).click()
    dialog.get_by_label("Tên workspace").fill("Independent")
    dialog.get_by_role("button", name="Chọn thư mục…").click()
    expect(dialog.locator("input[readonly]")).to_have_value("/fixture/folder-2")
    dialog.get_by_role("button", name="Lưu", exact=True).click()
    expect(dialog).to_have_count(0)
    selected = page.evaluate("rosterFixture['clawen:workspace-open']")
    assert selected == {"id": "standalone-folder", "path": "/fixture/folder-2", "projectId": ""}

    dialog = open_dialog(page, "clawen:manage-agents")
    dialog.get_by_role("button", name="Xóa", exact=True).click()
    expect(dialog.get_by_text("Tệp trên máy", exact=False)).to_be_visible()
    dialog.get_by_role("button", name="Xác nhận xóa").click()
    expect(dialog.get_by_text("Chưa có AI agent.", exact=False)).to_be_visible()
    assert page.evaluate("rosterFixture.changed") == 5


def main():
    handler = functools.partial(Handler, directory=str(ROOT / "frontend"))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page()
            page.set_default_timeout(6000)
            page.on("pageerror", lambda error: print("PAGE ERROR:", error, flush=True))
            page.goto(f"http://127.0.0.1:{server.server_port}/__roster_test__")
            test_dialog(page)
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print("ROSTER DIALOG PASS")


if __name__ == "__main__":
    main()
