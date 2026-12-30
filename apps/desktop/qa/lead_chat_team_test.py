"""Chat-first Team planning test with explicit local-only runtime fixture."""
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
    api.ListAgents = async () => (await list()).map(agent=>({...agent, legacy:false, role: agent.id==='black'?'lead':'code',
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
        const result = await request({...input,workerAgentIds:['black','orange','cat4'].filter(id=>id!==input.leadAgentId)});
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
    window.__seedLeadHistory = async () => {
        const current = (await api.ListTeamRuns(''))[0];
        const ids = window.__teamFixture.seedLeadHistory(14);
        ids.forEach(id=>origins[id]=current.sourceSessionId);
        save();
        return current.id;
    };

    api.GetTeamRun = async id => enrich(await get(id));
    const batch = api.GetTeamRuns;
    api.GetTeamRuns = async ids => {
        window.__leadBatchCalls = (window.__leadBatchCalls||0)+1;
        if (window.__failNextLeadBatch) { window.__failNextLeadBatch=false; window.__leadFailed=(window.__leadFailed||0)+1; throw Error('Fixture transient read failure'); }
        return (await batch(ids)).map(enrich);
    };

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
            assert page.evaluate("""async () => {
                const {getTeamSnapshots}=await import('/team-client.js');
                let calls=0;
                let release;
                const pending=new Promise(resolve=>release=resolve);
                const mock={GetTeamRuns:async ids=>{calls++;await pending;return ids.map(id=>({run:{id}}))}};
                const one=getTeamSnapshots(mock,['a','b']);
                const two=getTeamSnapshots(mock,['b']);
                release();
                const [first,second]=await Promise.all([one,two]);
                return calls===1 && first[1].run.id==='b' && second[0].run.id==='b';
            }""")

            if page.locator("#onboardingDialog[open]").is_visible():
                page.locator("#onboardingSkip").click()
            page.set_viewport_size({"width": 1100, "height": 800})
            page.locator("#railTasks").click()
            expect(page.locator(".team-launch")).to_be_visible()
            expect(page.locator(".team-runs")).not_to_be_visible()
            expect(page.locator("#teamPlanForm")).to_have_count(0)
            expect(page.locator("#teamLaunchWorkspace")).to_have_value("fixture-workspace")
            expect(page.locator("#teamLaunchWorkspace option[value=fixture-credentials-workspace]")).to_have_count(0)
            page.locator('.team-launch-lead[data-lead-id=black]').click()
            expect(page.get_by_role("button", name="Open agent chat")).to_be_enabled()
            page.screenshot(path="/tmp/clawen-guided-team-setup.png")
            page.get_by_role("button", name="Open agent chat").click()
            expect(page.locator("#teamTasksPage")).not_to_be_visible()
            page.set_viewport_size({"width": 1440, "height": 860})
            mode = page.locator(".lead-mode:visible")
            expect(mode.locator(".collaboration-summary")).to_have_attribute("data-mode","team")
            page.locator("[data-part=draft]:visible").fill("Prepare the implementation plan")
            page.locator("[data-action=send]:visible").click()
            expect(page.locator(".lead-plan-card")).to_contain_text("Workers have not started",timeout=30000)
            assert page.evaluate("window.__teamFixture.calls.worker") == 0
            assert page.evaluate("window.__testCounters.sends") == 0
            page.evaluate("window.__teamFixture.finishPlan()")
            expect(page.get_by_role("button",name="Approve plan")).to_be_visible(timeout=15000)
            assert page.evaluate("window.__teamFixture.calls.worker") == 0
            expect(page.locator(".lead-plan-card")).to_contain_text("Matches coding skill")
            page.wait_for_function("window.__leadBatchCalls>0")
            assert page.locator("#injected-team").count()==0
            page.screenshot(path="/tmp/clawen-lead-chat-approval.png")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            expect(page.get_by_role("button",name="Approve plan")).to_be_visible(timeout=15000)
            assert page.evaluate("window.__teamFixture.calls.worker") == 0
            page.get_by_role("button", name="Approve plan").click()
            expect(page.locator(".lead-plan-task").first).to_contain_text("Running")
            assert page.evaluate("window.__teamFixture.calls.worker")==1
            run_id = page.evaluate("window.__seedLeadHistory()")
            expect(page.get_by_role("button",name="Earlier team plans")).to_be_visible(timeout=15000)
            expect(page.locator(".lead-plan-card")).to_have_count(12)
            page.get_by_role("button",name="Earlier team plans").click()
            expect(page.get_by_role("button",name="Newer team plans")).to_be_visible(timeout=15000)
            expect(page.locator(".lead-plan-card")).to_have_count(3)
            page.get_by_role("button",name="Newer team plans").click()
            expect(page.locator(".lead-plan-card")).to_have_count(12)
            page.evaluate("id=>{window.__failNextLeadBatch=true;window.__teamFixture.finishTask(id)}",run_id)
            page.wait_for_function("window.__leadFailed===1")
            expect(page.locator(".lead-plan-card").last.locator(".lead-plan-task").first).to_contain_text("Completed",timeout=15000)
            last = page.locator(".lead-plan-card").last
            if last.evaluate("el => el.matches('details') && !el.open"):
                last.locator(":scope > summary").click()
            if not last.locator(".lead-worker-result").is_visible():
                last.locator(".lead-plan-detail").first.locator("summary").click()
            expect(last.locator(".lead-worker-result")).to_be_visible()
            page.set_viewport_size({"width":570,"height":850})
            page.screenshot(path="/tmp/clawen-lead-chat-narrow.png")
            assert page.evaluate("window.__testCounters.sends")==0
            assert not errors, errors
            print("PASS: chat-first plan, explicit roster, persisted source association, safe text, approval gates worker, narrow view.")
            browser.close()
    finally:
        server.shutdown()

if __name__ == "__main__":
    run()
