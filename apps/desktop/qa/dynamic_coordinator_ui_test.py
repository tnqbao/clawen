"""Dynamic coordinator browser fixture; no real provider processes."""
import functools
import http.server
import threading
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from lead_chat_team_test import ROOT, FIXTURE, TEAM_FIXTURE, PROJECT_FIXTURE, Handler

AUTO_FIXTURE = r"""
(() => {
    if (window !== window.top) return;
    const api = window.go.main.Runtime;
    const request = api.RequestProjectPlan;
    const collect = api.CollectTeamPlan;
    let empty;
    let automatic;
    let reportSnapshot = JSON.parse(localStorage.getItem('fixture-automatic-report') || 'null');
    const listRuns = api.ListTeamRuns;
    api.ListTeamRuns = async id => [...await listRuns(id), ...(reportSnapshot && (!id || id === reportSnapshot.run.workspaceId) ? [reportSnapshot.run] : [])];
    const getRun = api.GetTeamRun;
    api.GetTeamRun = async id => id === reportSnapshot?.run.id ? reportSnapshot : getRun(id);
    const getRuns = api.GetTeamRuns;
    api.GetTeamRuns = async ids => {
        const others = ids.filter(id => id !== reportSnapshot?.run.id);
        return [...(others.length ? await getRuns(others) : []), ...(ids.includes(reportSnapshot?.run.id) ? [reportSnapshot] : [])];
    };
    const history = api.ListMessages;
    api.ListMessages = async id => [...await history(id), ...(JSON.parse(localStorage.getItem("fixture-auto-answer") || "{}")[id] || [])];
    api.RequestProjectPlan = async input => {
        window.__lastCoordination = {...input};
        if (input.autoDispatchReadOnly && input.goal === 'Simple question') {
            empty = {...input, id:'fixture-empty', sessionId:'fixture-planner', turnId:'fixture-turn', status:'running', answerPreview:'One actual (partial)'};
            window.__finishAutoAnswer = () => {
                empty = {...empty, status:'completed', noDelegation:true, answerCommitted:true, answerPreview:undefined};
                const id = input.sourceSessionId, now = new Date().toISOString();
                const records = JSON.parse(localStorage.getItem('fixture-auto-answer') || '{}');
                records[id] = [{id:'reply-user',sessionId:id,turnId:'reply-turn',role:'user',content:input.goal,sequence:1,status:'completed',createdAt:now,updatedAt:now},
                    {id:'reply-assistant',sessionId:id,turnId:'reply-turn',role:'assistant',content:'One actual coordinator answer.',sequence:2,status:'completed',createdAt:now,updatedAt:now}];
                localStorage.setItem('fixture-auto-answer', JSON.stringify(records));
            };
            return empty;
        }
        if (input.autoDispatchReadOnly && input.goal === 'Two teammates') {
            const now = new Date().toISOString(), id = input.sourceSessionId;
            const run = {id:'auto-run',leadAgentId:input.leadAgentId,workspaceId:input.workspaceId,leadSessionId:'plan-session',
                sourceSessionId:id,reportSessionId:'report-session',reportTurnId:'report-turn',goal:input.goal,status:'completed',
                revision:1,createdAt:now,updatedAt:now,projectRouted:true};
            const tasks = ['black','cat4'].map((workerAgentId,index)=>({id:'worker-'+index,runId:run.id,workerAgentId,
                goal:'Check '+index,deliverable:'Finding '+index,dependencies:[],position:index,status:'completed',
                result:'Verified finding '+index,createdAt:now,updatedAt:now}));
            reportSnapshot = {run,tasks,attempts:[],approvals:[],lastSequence:1};
            automatic = {...input,id:'auto-request',runId:run.id,sessionId:run.leadSessionId,turnId:'plan-turn',
                status:'completed',reportPending:true,reportStatus:'running',reportPreview:'Combining actual findings'};
            window.__finishAutoReport = () => {
                automatic = {...automatic,reportPending:false,reportStatus:'completed',reportCommitted:true,reportPreview:undefined};
                const records = JSON.parse(localStorage.getItem('fixture-auto-answer') || '{}');
                const existing = records[id] || [];
                const sequence = existing.length + 1;
                records[id] = [...existing,{id:'report-user',sessionId:id,turnId:'coordinator-report-turn',role:'user',content:input.goal,sequence,status:'completed',createdAt:now,updatedAt:now},
                    {id:'report-assistant',sessionId:id,turnId:'coordinator-report-turn',role:'assistant',content:'Combined both findings.\n\n' + String.fromCharCode(96).repeat(3)+'html\n'+Array.from({length:20},(_,n)=>'<div>fixture '+n+'</div>').join('\n')+'\n'+String.fromCharCode(96).repeat(3),sequence:sequence+1,status:'completed',createdAt:now,updatedAt:now}];
                localStorage.setItem('fixture-auto-answer',JSON.stringify(records));
                localStorage.setItem('fixture-automatic-report',JSON.stringify(reportSnapshot));
            };
            return automatic;
        }
        return request(input);
    };
    api.CollectTeamPlan = async id => {
        if (id === empty?.id) return {request:empty};
        if (id === automatic?.id) return {request:automatic,snapshot:reportSnapshot};
        return collect(id);
    };
})();
"""

def run():
    server = http.server.HTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"])
            page = browser.new_page(viewport={"width":1440,"height":860})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready', e=>window.__ready=e.detail);" + FIXTURE + TEAM_FIXTURE + PROJECT_FIXTURE + AUTO_FIXTURE)
            page.goto(f"http://127.0.0.1:{server.server_port}/", wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            if page.locator("#onboardingDialog[open]").is_visible():
                page.locator("#onboardingSkip").click()
            assert page.evaluate("""async () => {
                const {LeadChat}=await import('/lead-chat.js');
                const member={id:'selected',provider:'codex',legacy:false,permissionMode:'read-only',skillIds:[]};
                const candidates=[member,
                    {id:'legacy',provider:'claude',legacy:true,permissionMode:'read-only',skillIds:['coding']},
                    {id:'no-skills',provider:'claude',legacy:false,permissionMode:'read-only',skillIds:[]},
                    {id:'wrong-permission',provider:'claude',legacy:false,permissionMode:'write',skillIds:['coding']},
                    {id:'valid',provider:'claude',legacy:false,permissionMode:'read-only',skillIds:['coding']}];
                const runtime={...window.go.main.Runtime,ListProjectAgents:async()=>candidates};
                const lead=new LeadChat(runtime,()=>{},()=>{},()=>{},()=>false);
                const context={tabId:'fixture',sessionId:'fixture',agent:{...member,name:'Agent'},selectedProvider:'claude',
                    workspace:{id:'workspace',projectId:'project',path:'/fixture/project',legacy:false},
                    providers:[{id:'codex',installed:false},{id:'claude',installed:true}]};
                lead.mode(context);
                await new Promise(resolve=>setTimeout(resolve,0));
                const mode=lead.mode(context);
                return mode.eligible && mode.count===1 && mode.mode==="auto";
            }""")
            page.locator("#railTasks").click()
            expect(page.locator(".team-launch-lead")).to_have_count(3)
            page.locator(".team-launch-lead[data-lead-id=orange]").click()
            page.get_by_role("button", name="Open agent chat").click()
            mode = page.locator(".lead-mode:visible")
            expect(mode.locator(".collaboration-summary")).to_have_attribute("data-mode", "team")
            mode.locator(".collaboration-summary").click()
            mode.get_by_role("button", name="Direct", exact=True).click()
            expect(page.locator("[data-action=send]:visible")).to_have_attribute("aria-label", "Send request")
            for width in (1440, 570):
                page.set_viewport_size({"width":width,"height":850})
                button = page.locator("[data-action=send]:visible").bounding_box()
                mode_box = mode.locator(".collaboration-summary").bounding_box()
                assert abs((button['y'] + button['height']/2) - (mode_box['y'] + mode_box['height']/2)) < 5, (button, mode_box)
                assert page.locator('.pane-composer:visible').evaluate('el=>el.scrollWidth<=el.clientWidth+1')
                page.locator('.pane-composer:visible').screenshot(path=str(Path(tempfile.gettempdir()) / f'clawen-compact-toolbar-{width}.png'))
            page.set_viewport_size({"width":1440,"height":850})
            mode.locator(".collaboration-summary").click()
            mode.get_by_role("button", name="Auto (read-only)", exact=True).click()
            expect(mode.locator(".collaboration-summary")).to_have_attribute("data-mode", "auto")
            assert "read-only" in mode.locator(".collaboration-summary").get_attribute("title")
            draft = page.locator("[data-part=draft]:visible")
            draft.fill("Simple question")
            page.locator("[data-action=send]:visible").click()
            expect(page.locator(".lead-answer-preview")).to_have_text("One actual (partial)",timeout=20000)
            expect(page.get_by_role("button", name="Stop planning")).to_be_visible()
            page.evaluate("window.__finishAutoAnswer()")
            expect(page.locator(".pane-transcript:visible")).to_contain_text("One actual coordinator answer.",timeout=20000)
            expect(page.locator(".lead-answer-preview")).to_have_count(0)
            expect(page.get_by_role("button", name="Continue directly")).to_have_count(0)
            assert page.evaluate("window.__lastCoordination.leadAgentId==='orange' && window.__lastCoordination.autoDispatchReadOnly===true && window.__lastCoordination.conversationReply===true && !!window.__lastCoordination.sourceSessionId")
            assert page.evaluate("window.__teamFixture.calls.worker === 0 && window.__testCounters.sends === 0")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            expect(page.locator(".pane-transcript:visible")).to_contain_text("One actual coordinator answer.",timeout=15000)
            expect(page.get_by_role("button", name="Continue directly")).to_have_count(0)
            expect(draft).to_have_value("")
            expect(mode.locator(".collaboration-summary")).to_have_attribute("data-mode", "auto")
            assert page.evaluate("window.__testCounters.sends===0")
            tabs = page.locator(".pane-tab-label").count()
            draft.fill("Two teammates")
            page.locator("[data-action=send]:visible").click()
            expect(page.locator(".lead-answer-preview")).to_have_text("Combining actual findings", timeout=20000)
            expect(page.locator(".lead-worker-result")).to_have_count(2)
            activity = page.locator("details.lead-plan-activity")
            expect(activity).to_have_count(1)
            expect(activity.locator("summary").first).to_contain_text("2/2 completed")
            expect(activity.locator(".lead-worker-result").first).not_to_be_visible()
            expect(page.get_by_role("button", name="Stop report")).to_be_visible()
            expect(page.get_by_role("button", name="Synthesize report (optional)")).to_have_count(0)
            page.evaluate("window.__finishAutoReport()")
            expect(page.locator(".pane-transcript:visible")).to_contain_text("Combined both findings.", timeout=20000)
            expect(page.locator(".lead-answer-preview")).to_have_count(0)
            expect(page.locator(".pane-transcript:visible").get_by_text("Two teammates", exact=True)).to_have_count(1)
            expect(page.locator(".lead-worker-result")).to_have_count(2)
            expect(page.locator(".pane-tab-label")).to_have_count(tabs)
            expect(activity.locator(".lead-worker-result").first).not_to_be_visible()
            expect(activity.get_by_role("button", name="View summary transcript")).not_to_be_visible()
            expect(activity.get_by_role("button", name="Manage tasks")).not_to_be_visible()
            page.screenshot(path="/tmp/clawen-v005-agent-activity-collapsed.png")
            activity.locator("summary").first.click()
            expect(activity.get_by_role("button", name="View summary transcript")).to_be_visible()
            expect(activity.get_by_role("button", name="Manage tasks")).to_be_visible()
            activity.locator(".lead-plan-detail").first.locator("summary").click()
            expect(activity.locator(".lead-worker-result").first).to_be_visible()
            expect(activity.locator(".lead-worker-result").first).to_contain_text("Verified finding 0")
            code = page.locator(".runtime-code-disclosure")
            expect(code.locator("pre")).not_to_be_visible()
            expect(code.locator("summary")).to_have_text("View 20 lines")
            code.locator("summary").click()
            expect(code.locator("pre")).to_contain_text("<div>fixture 19</div>")
            assert page.locator(".runtime-code-copy").count()==1
            code.locator("summary").click()
            activity.locator("summary").first.scroll_into_view_if_needed()
            page.screenshot(path="/tmp/clawen-v005-agent-activity-expanded.png")
            mode.locator(".collaboration-summary").click()
            mode.get_by_role("button", name="Team", exact=True).click()
            draft.fill("Inspect source and review the result")
            page.locator("[data-action=send]:visible").click()
            expect(page.locator(".lead-plan-card").filter(has_text="Workers have not started")).to_be_visible(timeout=20000)
            assert page.evaluate("window.__lastCoordination.leadAgentId==='orange' && window.__lastCoordination.autoDispatchReadOnly===false")
            page.evaluate("window.__teamFixture.finishPlan()")
            expect(page.get_by_role("button", name="Approve plan")).to_be_visible(timeout=15000)
            expect(page.locator(".lead-plan-card").filter(has=page.get_by_role("button", name="Approve plan")).locator(".lead-plan-coordinator")).to_be_visible()
            assert page.evaluate("window.__teamFixture.calls.worker===0")
            page.set_viewport_size({"width":570,"height":850})
            expect(mode.locator(".collaboration-summary")).to_be_visible()
            mode.locator(".collaboration-summary").click()
            expect(mode.get_by_role("button",name="Auto (read-only)",exact=True)).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
            assert not errors, errors
            print("PASS: direct preview and durable reply, multi-agent synthesis preview and durable reply, no duplicate goal, explicit Team approval gate, narrow layout")
            browser.close()
    finally:
        server.shutdown()

if __name__ == "__main__":
    run()
