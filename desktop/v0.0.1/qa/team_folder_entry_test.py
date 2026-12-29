"""Tasks starts from a real local folder; no placeholder-only project selector."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright, expect
from lead_chat_team_test import FIXTURE, TEAM_FIXTURE, PROJECT_FIXTURE, ROOT, Handler

EMPTY = """
(() => {
    if (window !== window.top) return;
    const api = window.go.main.Runtime;
    const projects = [{id:'protected',name:'.aws',rootDir:'/fixture/.aws'}];
    const workspaces = [{id:'protected-ws',projectId:'protected',name:'.aws',path:'/fixture/.aws',legacy:false}];
    const members = new Map();
    const picks = ['', '/fixture/.ssh', '/fixture/Project-One', '', '/fixture/Project-Two'];
    let created = 0;
    window.folderCalls = {picked:0,created:0,teams:0};
    api.ListProjects = async () => structuredClone(projects);
    api.ListWorkspaces = async id => structuredClone(workspaces.filter(ws=>!id || ws.projectId===id));
    api.PickWorkspace = async () => {window.folderCalls.picked++;return picks.shift()||'';};
    api.CreateProject = async input => {
        window.folderCalls.created++;
        const project = {...input,id:'new-project-'+(++created)};
        projects.push(project);
        workspaces.push({id:'ws-'+created,projectId:project.id,name:project.name,path:input.rootDir,legacy:false});
        return structuredClone(project);
    };
    api.ListProjectAgents = async id => (await api.ListAgents()).filter(agent=>(members.get(id)||[]).includes(agent.id));
    api.SetProjectAgents = async (id,ids)=>{window.folderCalls.teams++;members.set(id,ids);return api.ListProjectAgents(id);};
})();
"""

def main():
    server = http.server.HTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=ROOT/"frontend"))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])
            page=browser.new_page(viewport={"width":610,"height":780})
            errors=[]
            page.on("pageerror",lambda error:errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready', e=>window.__ready=e.detail);"+FIXTURE+TEAM_FIXTURE+PROJECT_FIXTURE+EMPTY)
            page.route("**/office/**",lambda route:route.fulfill(status=200,content_type="text/html",body=""))
            page.goto(f"http://127.0.0.1:{server.server_port}/",wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            if page.locator("#onboardingDialog[open]").is_visible():page.locator("#onboardingSkip").click()
            page.locator("#railTasks").click()
            launcher=page.locator(".team-launch")
            folder=launcher.get_by_role("button",name="Open project folder")
            settings=page.locator("#providerSettingsPage")
            expect(folder).to_be_visible()
            expect(launcher.locator("#teamLaunchWorkspace")).not_to_be_visible()
            expect(launcher.get_by_role("heading", name="Start with a project")).to_be_visible()
            expect(launcher.locator(".team-launch-intro")).not_to_be_visible()
            expect(launcher.locator(".team-folder-error")).not_to_be_visible()
            expect(launcher.locator(".team-launch-guidance")).not_to_be_visible()
            tasks = page.locator("#teamTasksPage")
            print(f"Native-style team pane width {tasks.bounding_box()['width']:.0f}px")
            for theme in ("light", "dark", "dracula"):
                page.evaluate("async mode => (await import('/theme.js')).setTheme(mode)", theme)
                assert tasks.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
                tasks.screenshot(path=str(ROOT / "qa" / f"clawen-team-empty-polish-{theme}.png"))
            page.evaluate("async ()=>(await import('/theme.js')).setTheme('dark')")
            page.set_viewport_size({"width":390,"height":780})
            expect(folder).to_be_visible()
            assert tasks.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
            tasks.screenshot(path=str(ROOT / "qa" / "clawen-team-empty-polish-narrow.png"))
            page.set_viewport_size({"width":610,"height":780})
            page.screenshot(path=str(ROOT / "qa" / "clawen-team-folder-empty.png"))

            folder.click() # native cancel
            expect(folder).to_be_enabled()
            expect(settings).not_to_be_visible()
            assert page.evaluate("folderCalls.created") == 0

            folder.click() # protected result
            expect(launcher.get_by_role("status").filter(has_text="Choose a normal project folder")).to_be_visible()
            expect(settings).not_to_be_visible()
            assert page.evaluate("folderCalls.created") == 0
            tasks.screenshot(path=str(ROOT / "qa" / "clawen-team-empty-polish-invalid.png"))

            folder.click() # native success, create form prefilled
            expect(settings).to_be_visible()
            expect(settings.get_by_label("Project name")).to_have_value("Project-One")
            expect(settings.get_by_label("Local folder")).to_have_value("/fixture/Project-One")
            assert page.evaluate("folderCalls.created") == 0
            settings.get_by_role("button",name="Create and choose team").click()
            expect(settings.get_by_text("Project team",exact=True)).to_be_visible()
            settings.get_by_role("checkbox",name="Minh").check()
            settings.get_by_role("checkbox",name="Cam").check()
            settings.get_by_role("button",name="Save team").click()
            expect(settings.get_by_text("Project-One",exact=True).first).to_be_visible()
            assert page.evaluate("folderCalls.created") == 1
            assert page.evaluate("folderCalls.teams") == 1
            settings.locator("#settingsBack").click()
            if not launcher.is_visible():page.locator("#railTasks").click()
            expect(launcher.locator("#teamLaunchWorkspace")).to_have_value("ws-1")
            expect(folder).to_be_visible()
            expect(launcher.locator("option[value=protected-ws]")).to_have_count(0)
            expect(launcher.get_by_role("heading", name="Start with a project")).not_to_be_visible()
            expect(launcher.get_by_role("heading", name="Start a team task")).to_be_visible()
            tasks.screenshot(path=str(ROOT / "qa" / "clawen-team-empty-polish-populated.png"))
            folder.click() # cancelling add must preserve current project
            expect(folder).to_be_enabled()
            expect(launcher.locator("#teamLaunchWorkspace")).to_have_value("ws-1")
            expect(settings).not_to_be_visible()
            folder.click() # add another project direct
            expect(settings.get_by_label("Project name")).to_have_value("Project-Two")
            assert page.evaluate("folderCalls.created") == 1
            settings.locator("#settingsBack").click()
            if not launcher.is_visible():page.locator("#railTasks").click()
            expect(launcher.locator("#teamLaunchWorkspace")).to_have_value("ws-1")
            page.set_viewport_size({"width":390,"height":780})
            page.screenshot(path=str(ROOT / "qa" / "clawen-team-folder-selected-narrow.png"))
            assert not errors,errors
            print("PASS empty/invalid project, native picker cancellation, direct create+team, valid selection and add folder")
            browser.close()
    finally:
        server.shutdown()

if __name__ == "__main__":
    main()
