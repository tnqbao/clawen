"""Plan revision and blocked-task skip through the real lead and Tasks UI, fixture only."""
import functools
import http.server
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import ROOT, FIXTURE, Handler

TEAM_FIXTURE = (ROOT / "qa" / "team-task-fixture.js").read_text()
PROJECT_FIXTURE = r"""
(() => {
    if (window !== window.top) return;
    const api = window.go.main.Runtime;
    const list = api.ListAgents;
    api.ListAgents = async () => (await list()).map(agent=>({...agent, role: agent.id==='black'?'lead':'code',
        skillIds:agent.id==='black'?['planning','delegation']:['coding']}));
    api.ListProjectAgents = async id => id==='fixture-project'?(await api.ListAgents()).filter(agent=>['black','orange','cat4'].includes(agent.id)):[];
    const projects=api.ListProjects, workspaces=api.ListWorkspaces;
    api.ListProjects=async()=>[...(await projects()),{id:'fixture-credentials',name:'.aws',rootDir:'/fixture/.aws'}];
    api.ListWorkspaces=async id=>[...(await workspaces(id)),...(id===''?[{id:'fixture-credentials-workspace',projectId:'fixture-credentials',name:'.aws',path:'/fixture/.aws',legacy:false}]:[])];
    const request = api.RequestTeamPlan;
    const collect = api.CollectTeamPlan;
    const runs = api.ListTeamRuns;
    const get = api.GetTeamRun;
    const origins = JSON.parse(localStorage.getItem('lead-fixture-origins')||'{}');
    const save = () => localStorage.setItem('lead-fixture-origins', JSON.stringify(origins));
    api.RequestProjectPlan = async input => {
        if ('workerAgentIds' in input) throw Error('Manual worker selection sent from chat');
        if (!input.sourceSessionId) throw Error('Missing source session');
        const result = await request({...input,workerAgentIds:['orange','cat4']});
        origins[result.id] = input.sourceSessionId;
        save();
        return result;
    };
    const enrich = snapshot => ({...snapshot,run:{...snapshot.run,sourceSessionId:origins[snapshot.run.id]},
        tasks:snapshot.tasks.map(task=>({...task,workerRole:'code',requiredSkillIds:['coding'],assignmentReason:'Matches coding skill'}))});
    api.CollectTeamPlan = async id => {
        const result = await collect(id);
        if (!result.snapshot) return result;
        origins[result.snapshot.run.id] = origins[id]; save();
        return {...result,snapshot:enrich(result.snapshot)};
    };
    api.ListTeamRuns = async id => (await runs(id)).map(run=>({...run,sourceSessionId:origins[run.id]}));
    api.GetTeamRun = async id => enrich(await get(id));
    const decide = api.DecideTeamRun;
    api.DecideTeamRun = async input => enrich(await decide(input));
    const revise = api.ReviseTeamPlan;
    api.ReviseTeamPlan = async input => enrich(await revise(input));
    const skip = api.SkipBlockedTeamTask;
    api.SkipBlockedTeamTask = async input => enrich(await skip(input));
})();
"""

def run():
    server = http.server.HTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True,args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])
            page = browser.new_page(viewport={"width":1440,"height":860})
            errors = []
            page.on("pageerror",lambda error: errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready', e=>window.__ready=e.detail);" + FIXTURE + TEAM_FIXTURE + PROJECT_FIXTURE)
            page.goto(f"http://127.0.0.1:{server.server_port}/",wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            if page.locator("#onboardingDialog[open]").is_visible():
                page.locator("#onboardingSkip").click()
            page.set_viewport_size({"width": 1100, "height": 800})
            page.locator("#railTasks").click()
            expect(page.locator(".team-launch")).to_be_visible()
            expect(page.locator(".team-runs")).not_to_be_visible()
            expect(page.locator("#teamPlanForm")).to_have_count(0)
            expect(page.locator("#teamLaunchWorkspace")).to_have_value("fixture-workspace")
            expect(page.locator("#teamLaunchWorkspace option[value=fixture-credentials-workspace]")).to_have_count(0)
            expect(page.get_by_role("button", name="Open lead chat")).to_be_enabled()
            page.screenshot(path="/tmp/clawen-guided-team-setup.png")
            page.get_by_role("button", name="Open lead chat").click()
            expect(page.locator("#teamTasksPage")).not_to_be_visible()
            page.set_viewport_size({"width": 1440, "height": 860})
            mode = page.locator(".lead-mode:visible")
            expect(mode.get_by_role("button",name="Team",exact=True)).to_have_attribute("aria-pressed","true")
            page.locator("[data-part=draft]:visible").fill("Prepare the implementation plan")
            page.locator("[data-action=send]:visible").click()
            expect(page.locator(".lead-plan-card")).to_contain_text("Workers have not started",timeout=30000)
            assert page.evaluate("window.__teamFixture.calls.worker") == 0
            assert page.evaluate("window.__testCounters.sends") == 0
            page.evaluate("window.__teamFixture.finishPlan()")
            expect(page.get_by_role("button",name="Approve plan")).to_be_visible(timeout=15000)
            assert page.evaluate("window.__teamFixture.calls.worker") == 0
            expect(page.locator(".lead-plan-card")).to_contain_text("Matches coding skill")
            assert page.locator("#injected-team").count()==0
            page.get_by_role("button",name="Revise plan",exact=True).click()
            editor = page.locator(".team-revision-editor:visible")
            expect(editor).to_be_visible()
            expect(page.get_by_role("button", name="Approve plan")).to_be_disabled()
            editor.get_by_label("Objective",exact=True).fill("Revised goal")
            editor.get_by_label("Assignment",exact=True).first.fill("Revised assignment")
            editor.get_by_role("button",name="Review changes").click()
            expect(editor.locator(".team-diff-after")).to_have_count(2)
            page.evaluate("window.__rejectRevision=true")
            editor.get_by_role("button",name="Save revised plan").click()
            expect(editor).to_contain_text("Revision rejected by fixture")
            expect(page.locator(".lead-plan-task").first).to_contain_text("Inspect source")
            assert page.evaluate("window.__teamFixture.calls.worker")==0
            page.evaluate("window.__rejectRevision=false")
            editor.get_by_role("button",name="Save revised plan").click()
            expect(editor).to_have_count(0)
            expect(page.locator(".lead-plan-task").first).to_contain_text("Revised assignment")
            expect(page.get_by_role("button",name="Approve plan")).to_be_enabled()
            assert page.evaluate("window.__teamFixture.calls.worker")==0
            assert page.evaluate("window.__teamFixture.calls.revise")==1
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            expect(page.get_by_role("button",name="Approve plan")).to_be_visible(timeout=15000)
            expect(page.locator(".lead-plan-task").first).to_contain_text("Revised assignment")
            page.locator(".team-revision-history summary").click()
            expect(page.locator(".team-revision-history")).to_contain_text("Changes from revision 1")
            assert page.evaluate("window.__teamFixture.calls.worker")==0
            page.get_by_role("button", name="Approve plan").click()
            expect(page.locator(".lead-plan-task").first).to_contain_text("Running")
            assert page.evaluate("window.__teamFixture.calls.worker")==1
            page.evaluate("window.__teamFixture.blockWaitingTasks()")
            page.get_by_role("button",name="Skip blocked task").click()
            expect(editor).to_contain_text("Dependent tasks remain blocked")
            expect(editor.get_by_role("button",name="Confirm skip")).to_be_disabled()
            editor.get_by_label("Reason for skipping").fill("Dependency failed")
            editor.get_by_role("button",name="Confirm skip").click()
            expect(page.locator(".lead-plan-task").last).to_contain_text("Skipped: Dependency failed")
            assert page.evaluate("window.__teamFixture.calls.skip")==1
            assert page.evaluate("window.__teamFixture.calls.worker")==1
            page.get_by_role("button",name="Task details").click()
            expect(page.locator(".team-task").last).to_contain_text("Skipped: Dependency failed")
            expect(page.locator(".team-task").last.get_by_role("button",name="Retry task")).to_have_count(0)
            page.set_viewport_size({"width":570,"height":850})
            page.screenshot(path="/tmp/clawen-revision-narrow.png")
            assert page.evaluate("window.__testCounters.sends")==0
            assert not errors, errors
            print("PASS: revision diff, failed revision preserves plan, reapproval, persisted history, blocked skip reason, no retry, no extra worker.")
            browser.close()
    finally:
        server.shutdown()

if __name__ == "__main__":
    run()
