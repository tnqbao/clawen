"""Remote host UI isolation fixture; all runtime calls are synthetic."""
import functools
import http.server
import threading
from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import ROOT, FIXTURE, Handler

REMOTE_FIXTURE = r"""
(() => {
    if (window !== window.top) return;
    const api = window.go.main.Runtime;
    const hosts = [
        {id:'ssh-fixture',kind:'ssh',name:'Remote SSH',host:'example.invalid',user:'dev',projectPath:'/remote/project',canTest:true,canExecute:false},
        {id:'wsl-fixture',kind:'wsl',name:'Remote WSL',distribution:'Fixture',projectPath:'/wsl/project',canTest:true,canExecute:false}
    ];
    const local = api.CreateSession;
    const list = api.ListSessions;
    const send = api.Send;
    const remote = JSON.parse(localStorage.getItem('remote-fixture-sessions')||'{}');
    const enrich = session => remote[session.id] ? {...session,hostId:remote[session.id],workingDir:'/remote/project',personal:false,
        remoteResumeBlocked:localStorage.getItem('remote-fixture-blocked')==='1'} : session;
    window.remoteCalls = {discover:0,create:0,local:0,send:0};
    api.ListWorkspaceHosts = async () => hosts;
    api.DiscoverRemoteProviders = async id => {
        window.remoteCalls.discover++;
        if (id==='wsl-fixture') throw Error('Fixture WSL probe failed');
        if (id!=='ssh-fixture') throw Error('Unexpected host');
        return [{id:'codex',name:'Codex',installed:true,enabled:true,authStatus:'not_checked'}];
    };
    api.CreateSession = async input => {window.remoteCalls.local++; return local(input);};
    api.CreateRemoteSession = async (input,hostId) => {
        if (hostId!=='ssh-fixture' || input.workingDir || input.workspaceId || input.model || input.effort) throw Error('Leaked local scope');
        window.remoteCalls.create++;
        const session=await local({...input,workingDir:''});
        remote[session.id]=hostId;
        localStorage.setItem('remote-fixture-sessions',JSON.stringify(remote));
        return enrich(session);
    };
    api.ListSessions = async id => (await list(id)).map(enrich);
    api.Send = async (id,prompt) => {
        if (!remote[id]) throw Error('Remote prompt reached local session');
        window.remoteCalls.send++;
        return send(id,prompt);
    };
})();
"""

def run():
    server = http.server.HTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=ROOT/"frontend"))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])
            page=browser.new_page(viewport={"width":1440,"height":860})
            errors=[]
            page.on("pageerror",lambda error:errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"+FIXTURE+REMOTE_FIXTURE)
            page.goto(f"http://127.0.0.1:{server.server_port}/",wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            if page.locator("#onboardingDialog[open]").is_visible(): page.locator("#onboardingSkip").click()
            page.locator("[data-action=new-tab]:visible").click()
            host=page.get_by_label("Execution host")
            expect(host.locator("option[value=ssh-fixture]")).to_have_count(1)
            expect(host).to_have_value("")
            assert page.evaluate("remoteCalls.discover===0 && remoteCalls.create===0")
            host.select_option("wsl-fixture")
            draft=page.locator("[data-part=draft]:visible")
            draft.fill("Remote-only request")
            expect(page.locator("[data-action=send]:visible")).to_be_disabled()
            assert page.evaluate("remoteCalls.discover===0")
            page.get_by_role("button",name="Discover CLI").click()
            expect(page.locator("[data-part=host-notice]")).to_contain_text("Fixture WSL probe failed")
            expect(page.locator("[data-action=send]:visible")).to_be_disabled()
            assert page.evaluate("remoteCalls.local===0 && remoteCalls.create===0 && remoteCalls.send===0")
            host.select_option("ssh-fixture")
            expect(page.locator("[data-action=send]:visible")).to_be_disabled()
            expect(page.locator("[data-part=host-notice]")).to_contain_text("/remote/project")
            expect(page.locator("[data-part=lead-mode]")).to_be_hidden()
            expect(page.locator("[data-part=workspace-button]")).to_be_hidden()
            page.get_by_role("button",name="Discover CLI").click()
            expect(page.locator("[data-part=host-notice]")).to_contain_text("sign-in is not verified")
            page.locator("[data-part=provider-choice]").click()
            page.locator("[data-action=pick-provider][data-value=codex]").click()
            expect(page.locator("[data-action=send]:visible")).to_be_enabled()
            page.locator("[data-action=send]:visible").click()
            page.wait_for_function("remoteCalls.create===1 && remoteCalls.send===1",timeout=30000)
            assert page.evaluate("remoteCalls.local===0")
            page.wait_for_function("JSON.parse(localStorage.getItem('clawen-test-store')).sessions.at(-1).status==='completed'",timeout=15000)
            expect(host).to_be_disabled()
            expect(page.locator("[data-part=host-notice]")).to_contain_text("/remote/project")
            page.evaluate("localStorage.setItem('remote-fixture-blocked','1')")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            expect(host).to_have_value("ssh-fixture")
            expect(host).to_be_disabled()
            expect(page.locator("[data-part=host-notice]")).to_contain_text("Start a new chat")
            draft.fill("Must not resume")
            expect(page.locator("[data-action=send]:visible")).to_be_disabled()
            assert page.evaluate("remoteCalls.discover===0 && remoteCalls.local===0 && remoteCalls.send===0")
            page.set_viewport_size({"width":570,"height":850})
            assert page.evaluate("document.documentElement.scrollWidth<=window.innerWidth")
            assert not errors,errors
            print("PASS: explicit remote probe, failed probe no local fallback, selected scope and CLI, immutable session, blocked resume, narrow")
            browser.close()
    finally:
        server.shutdown()

if __name__=="__main__":
    run()
