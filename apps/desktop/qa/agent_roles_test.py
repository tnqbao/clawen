"""Role and explicit project membership UI: desktop and narrow Vietnamese."""
import functools
import http.server
import os
from pathlib import Path
import threading

from playwright.sync_api import expect, sync_playwright

from roster_dialog_test import FIXTURE, Handler, ROOT

ROLE_FIXTURE = FIXTURE.replace(
    "window.rosterFixture = data;",
    """window.rosterFixture = data;
    const memberships = { 'p1': [] };
    data.memberships = memberships;
    const roles = [
        {id:'general', label:'General', defaultSkillIds:['research']},
        {id:'lead', label:'Lead', defaultSkillIds:['planning','delegation']},
        {id:'code', label:'Code', defaultSkillIds:['coding','testing']},
    ];
    const skills = ['research','planning','delegation','coding','testing'].map(
        id => ({ id, label:id[0].toUpperCase()+id.slice(1), description:id }));
    """,
).replace(
    "ListAgents: async () => agents,",
    """ListAgents: async () => agents,
    ListAgentRoleCatalog: async () => ({roles,skills}),
    ListProjectAgents: async id => agents.filter(a => (memberships[id] || []).includes(a.id)),
    SetProjectAgents: async (id,ids) => {
        memberships[id]=ids;
        return agents.filter(a => ids.includes(a.id));
    },
    """,
)


def test(page, language, screenshot_dir):
    def label(en, vi):
        return vi if language == "vi" else en

    if language == "vi":
        page.evaluate("localStorage.setItem('clawen.ui.language.v1','vi')")
        page.reload()

    page.evaluate(ROLE_FIXTURE)
    page.evaluate("""async () => {
        const {mountRosterSettings} = await import('/roster-dialog.js');
        rosterFixture.agents.push(
          {id:'a1',name:'Lead cat',avatar:'black',provider:'codex',role:'lead',skillIds:['planning','delegation']},
          {id:'a2',name:'Code cat',avatar:'orange',provider:'claude',role:'code',skillIds:['coding','testing']},
          {id:'a3',name:'Other cat',avatar:'cat4',provider:'',role:'general',skillIds:[]}
        );
        rosterFixture.projects.push({id:'p1',name:'Clawen',rootDir:'/code/clawen'});
        const shell = document.createElement('main');
        shell.style.cssText='max-width:680px;margin:20px auto;padding:0 10px;';
        shell.id='fixture-host';
        document.body.append(shell);
        window.openSettings = mode => {
          shell.replaceChildren();
          mountRosterSettings(shell,mode,()=>{});
        };
        openSettings('agents');
    }""")
    dialog = page.locator("#fixture-host .roster-inline")
    expect(dialog.get_by_text("Lead cat")).to_be_visible()
    dialog.get_by_role("button", name=label("Edit","Sửa"), exact=True).first.click()
    role = dialog.get_by_label(label("Role","Vai trò"), exact=True)
    expect(role).to_have_value("lead")
    expect(dialog.get_by_role("checkbox", name=label("Planning","Lập kế hoạch"))).to_be_checked()
    expect(dialog.get_by_role("checkbox", name=label("Delegation","Phân công"))).to_be_checked()
    role.select_option("code")
    expect(dialog.get_by_role("checkbox", name=label("Coding","Lập trình"))).to_be_checked()
    dialog.get_by_role("checkbox", name=label("Testing","Kiểm thử")).uncheck()
    expect(dialog.get_by_text(label("Skills · 1 enabled","Kỹ năng · 1 đã bật"))).to_be_visible()
    dialog.get_by_text(label("Other skills","Kỹ năng khác"), exact=True).click()
    dialog.get_by_role("checkbox", name=label("Planning","Lập kế hoạch")).check()
    dialog.get_by_role("button", name=label("Reset defaults","Khôi phục mặc định")).click()
    expect(dialog.get_by_role("checkbox", name=label("Testing","Kiểm thử"))).to_be_checked()
    role.select_option("lead")
    dialog.get_by_role("checkbox", name=label("Delegation","Phân công")).uncheck()
    if screenshot_dir:
        dialog.screenshot(path=str(screenshot_dir / f"role-editor-{language}.png"))
    assert dialog.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
    dialog.get_by_role("button", name=label("Save changes","Lưu thay đổi")).click()
    expect(dialog.get_by_text("Lead cat")).to_be_visible()
    assert page.evaluate("rosterFixture.agents[0].skillIds") == ["planning"]

    page.evaluate("openSettings('projects')")
    dialog.get_by_role("button", name=label("Manage team","Quản lý đội ngũ"), exact=True).click()
    expect(dialog.get_by_text(label("0 selected","Đã chọn 0"))).to_be_visible()
    dialog.get_by_role("checkbox", name="Lead cat").check()
    dialog.get_by_role("checkbox", name="Code cat").check()
    expect(dialog.get_by_text(label("2 selected","Đã chọn 2"))).to_be_visible()
    if screenshot_dir:
        dialog.screenshot(path=str(screenshot_dir / f"project-team-{language}.png"))
    assert dialog.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
    dialog.get_by_role("button", name=label("Save team","Lưu đội ngũ"), exact=True).click()
    expect(dialog.get_by_text("Clawen", exact=True)).to_be_visible()
    assert page.evaluate("rosterFixture.memberships.p1") == ["a1","a2"]
    dialog.get_by_role("button", name=label("Manage team","Quản lý đội ngũ"), exact=True).click()
    expect(dialog.get_by_role("checkbox", name="Lead cat")).to_be_checked()
    expect(dialog.get_by_role("checkbox", name="Other cat")).not_to_be_checked()


def main():
    screenshot_dir = os.environ.get("CLAWEN_ROLE_QA_SCREENSHOTS")
    screenshot_dir = Path(screenshot_dir) if screenshot_dir else None
    if screenshot_dir:
        screenshot_dir.mkdir(parents=True, exist_ok=True)
    handler = functools.partial(Handler, directory=str(ROOT / "frontend"))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            for language, viewport in (("en", {"width":1440,"height":900}), ("vi", {"width":350,"height":740})):
                page = browser.new_page(viewport=viewport)
                page.set_default_timeout(6000)
                page.goto(f"http://127.0.0.1:{server.server_port}/__roster_test__")
                test(page, language, screenshot_dir)
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    print("ROLE SKILLS AND EXPLICIT PROJECT TEAM EN/VI PASS")


if __name__ == "__main__":
    main()
