"""Dynamic coordinator browser fixture; no real provider processes."""
import functools
import http.server
import threading
from playwright.sync_api import sync_playwright, expect
from lead_chat_team_test import ROOT, FIXTURE, TEAM_FIXTURE, PROJECT_FIXTURE, Handler

AUTO_FIXTURE = r"""
(() => {
    if (window !== window.top) return;
    const api = window.go.main.Runtime;
    const request = api.RequestProjectPlan;
    const collect = api.CollectTeamPlan;
    let empty;
    const history = api.ListMessages;
    api.ListMessages = async id => [...await history(id), ...(JSON.parse(localStorage.getItem("fixture-auto-answer") || "{}")[id] || [])];
    api.RequestProjectPlan = async input => {
        window.__lastCoordination = {...input};
        if (input.autoDispatchReadOnly && input.goal === 'Simple question') {
            empty = {...input, id:'fixture-empty', sessionId:'fixture-planner', turnId:'fixture-turn', status:'completed', noDelegation:true, answerCommitted:true};
            const id = input.sourceSessionId, now = new Date().toISOString();
            const records = JSON.parse(localStorage.getItem('fixture-auto-answer') || '{}');
            records[id] = [{id:'reply-user',sessionId:id,turnId:'reply-turn',role:'user',content:input.goal,sequence:1,status:'completed',createdAt:now,updatedAt:now},
                {id:'reply-assistant',sessionId:id,turnId:'reply-turn',role:'assistant',content:'One actual coordinator answer.',sequence:2,status:'completed',createdAt:now,updatedAt:now}];
            localStorage.setItem('fixture-auto-answer', JSON.stringify(records));
            return empty;
        }
        return request(input);
    };
    api.CollectTeamPlan = async id => id === empty?.id ? {request:empty} : collect(id);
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
                page.locator('.pane-composer:visible').screenshot(path=f'/tmp/clawen-compact-toolbar-{width}.png')
            page.set_viewport_size({"width":1440,"height":850})
            mode.locator(".collaboration-summary").click()
            mode.get_by_role("button", name="Auto (read-only)", exact=True).click()
            expect(mode.locator(".collaboration-summary")).to_have_attribute("data-mode", "auto")
            assert "read-only" in mode.locator(".collaboration-summary").get_attribute("title")
            draft = page.locator("[data-part=draft]:visible")
            draft.fill("Simple question")
            page.locator("[data-action=send]:visible").click()
            expect(page.locator(".pane-transcript:visible")).to_contain_text("One actual coordinator answer.",timeout=20000)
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
            mode.locator(".collaboration-summary").click()
            mode.get_by_role("button", name="Team", exact=True).click()
            draft.fill("Inspect source and review the result")
            page.locator("[data-action=send]:visible").click()
            expect(page.locator(".lead-plan-card")).to_contain_text("Workers have not started", timeout=20000)
            assert page.evaluate("window.__lastCoordination.leadAgentId==='orange' && window.__lastCoordination.autoDispatchReadOnly===false")
            page.evaluate("window.__teamFixture.finishPlan()")
            expect(page.get_by_role("button", name="Approve plan")).to_be_visible(timeout=15000)
            expect(page.locator(".lead-plan-coordinator")).to_be_visible()
            assert page.evaluate("window.__teamFixture.calls.worker===0")
            page.set_viewport_size({"width":570,"height":850})
            expect(mode.locator(".collaboration-summary")).to_be_visible()
            mode.locator(".collaboration-summary").click()
            expect(mode.get_by_role("button",name="Auto (read-only)",exact=True)).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
            assert not errors, errors
            print("PASS: non-lead coordinator, default Auto and real answer without direct resend, explicit override, Team approval gate, narrow layout")
            browser.close()
    finally:
        server.shutdown()

if __name__ == "__main__":
    run()
