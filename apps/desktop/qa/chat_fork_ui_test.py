"""Branch and duplicate from real UI using persistent local Wails-contract fixture."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import ROOT, FIXTURE, Handler

FORK_FIXTURE = FIXTURE.replace(
    'const data = JSON.parse',
    """seed.sessions[0].status='completed';
    seed.sessions[0].providerSessionId='private-source-provider';
    seed.sessions[2].teamManaged=true;
    seed.sessions[2].status='completed';
    seed.sessions.push({...session('running-chat','cat4','Running fixture'),status:'running'});
    seed.messages['minh-1'].push(message('minh-1','next','user','Later question',3),
        message('minh-1','next','assistant','Later **answer**',4));
    const data = JSON.parse""",
).replace(
    'ListMessages: async id => {',
    """ForkSession: async input => {
        window.__forks.push(clone(input));
        if(window.__delayFork) await new Promise(resolve=>{window.__releaseFork=resolve;});
        if (window.__rejectFork) throw new Error('Finish the team run before branching.');
        const source=data.sessions.find(s=>s.id===input.sessionId);
        if (!source || source.status!=='completed' || source.teamManaged) throw new Error('Not eligible');
        const history=data.messages[source.id];
        const index=input.throughMessageId?history.findIndex(m=>m.id===input.throughMessageId):history.length-1;
        const end=input.throughMessageId&&history[index].role==='user'?index:index+1;
        const id='fork-'+(++data.count);
        const branch=!!input.throughMessageId;
        const item={...source,id,providerSessionId:'',status:end?'completed':'idle',
            title:(branch?'Branch: ':'Copy: ')+source.title,forkSourceSessionId:source.id,
            forkSourceMessageId:input.throughMessageId,forkMode:branch?'branch':'duplicate',
            forkContextMode:'visible-transcript'};
        data.sessions.push(item);
        data.messages[id]=history.slice(0,end).map(m=>({...m,id:id+'-'+m.id,turnId:id+'-'+m.turnId,sessionId:id}));
        save();
        return clone(item);
    },
    ListProviderModelCapabilities: async provider => ({
        provider,source:'local-cache',models:[{id:'fixture-model',label:'Fixture model',
        efforts:['high'],defaultEffort:'high',availability:'catalog-listed'}],fastSupported:false,fastReason:'Unsupported'
    }),
    SetSessionModelOptions: async (id,model,effort) => {
        window.__modelOptions.push({id,model,effort});
        await new Promise(resolve=>{window.__releaseModel=resolve;});
        const item=data.sessions.find(s=>s.id===id);
        item.model=model;item.effort=effort;save();
        return clone(item);
    },
    ListToolActivity: async id => id==='minh-1'?[{sessionId:id,turnId:'old',toolId:'tool-secret',
        toolCategory:'command',toolStatus:'completed',toolAction:'terminal',
        toolDetails:{tool:'exec',command:'PRIVATE_TOOL_ARG',outputPreview:['PRIVATE_OUTPUT']}}]:[],
    ListMessages: async id => {""",
).replace(
    'window.__testCounters = counters;',
    """window.__testCounters = counters;
    window.__forks=[];
    window.__modelOptions=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText: async text=>{window.__clipboard=text;}}});""",
)


def run():
    server = http.server.HTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT/"frontend"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"])
            page = browser.new_page(viewport={"width":1440,"height":850})
            errors=[]
            page.set_default_timeout(5000)
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.add_init_script("if(!localStorage.getItem('clawen.ui.language.v1'))localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);" + FORK_FIXTURE)
            url=f"http://127.0.0.1:{server.server_port}/"
            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            if page.locator("#onboardingDialog[open]").is_visible():
                page.locator("#onboardingSkip").click()
            page.locator('[data-agent="black"]').click()
            page.locator('[data-session="minh-1"]').click()
            pane=page.locator(".pane-focused")
            transcript=pane.locator(".pane-transcript")
            expect(transcript.locator("[data-message-id]")).to_have_count(4)
            menu=pane.locator(".pane-conversation-menu")
            # Draft keystrokes must not traverse history or rebuild the message action controls.
            page.evaluate("""() => {
                window.__forkScans=0;
                const original=Element.prototype.querySelectorAll;
                Element.prototype.querySelectorAll=function(selector) {
                    if(selector==='[data-action=branch-message]') window.__forkScans++;
                    return original.call(this,selector);
                };
            }""")
            draft=pane.locator('[data-part=draft]')
            draft.press_sequentially("unsent draft")
            draft.fill("")
            assert page.evaluate("window.__forkScans")==0

            menu.locator("summary").focus()
            page.keyboard.press("Enter")
            expect(menu).to_have_attribute("open","")
            page.keyboard.press("Escape")
            expect(menu).not_to_have_attribute("open","")
            menu.locator("summary").click()
            menu.locator('[data-action="copy-conversation"]').click()
            page.wait_for_function("window.__clipboard?.includes('Later **answer**')")
            copied=page.evaluate("window.__clipboard")
            assert 'You:\nHistorical question' in copied and 'Minh:\nHistorical answer' in copied,copied
            assert 'PRIVATE_TOOL_ARG' not in copied and 'PRIVATE_OUTPUT' not in copied,copied

            response=transcript.locator('[data-message-id="old-assistant"]')
            response.hover()
            response.locator('[data-action="branch-message"]').click()
            dialog=page.locator(".chat-fork-dialog[open]")
            expect(dialog).to_contain_text("2 messages")
            expect(dialog).to_contain_text("Historical answer")
            expect(dialog).to_contain_text("not a cloned provider session")
            page.set_viewport_size({"width":570,"height":720})
            for theme in ("dark","dracula","light"):
                page.evaluate("theme=>document.documentElement.dataset.theme=theme",theme)
                assert dialog.evaluate("n=>n.getBoundingClientRect().left>=0&&n.getBoundingClientRect().right<=innerWidth+1")
                with open("/tmp/clawen-fork-"+theme+".png","wb") as shot: shot.write(page.screenshot())
            page.keyboard.press("Escape")
            expect(dialog).to_have_count(0)
            assert page.evaluate("window.__forks.length")==0
            page.set_viewport_size({"width":1440,"height":850})
            response.hover()
            response.locator('[data-action="branch-message"]').click()
            page.evaluate("window.__rejectFork=true")
            dialog.locator(".fork-dialog-submit").click()
            expect(dialog.locator(".fork-dialog-error")).to_contain_text("Finish the team run")
            expect(transcript.locator("[data-message-id]")).to_have_count(4)
            page.evaluate("window.__rejectFork=false;window.__delayFork=true")
            dialog.locator(".fork-dialog-submit").click()
            page.wait_for_function("typeof window.__releaseFork === 'function'")
            expect(draft).to_be_disabled()
            expect(dialog.locator(".fork-dialog-submit")).to_be_disabled()
            draft.evaluate("""n=>{n.value='Race prompt';n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));}""")
            assert page.evaluate("window.__testCounters.sends")==0
            page.evaluate("window.__delayFork=false;window.__releaseFork()")
            expect(dialog).to_have_count(0)
            expect(pane.locator(".pane-tab.tab-active .pane-tab-title")).to_contain_text("Branch:")
            expect(transcript.locator("[data-message-id]")).to_have_count(2)
            expect(transcript.locator(".fork-origin")).to_contain_text("Branched chat")
            assert page.evaluate("window.__forks.at(-1).throughMessageId")=="old-assistant"

            # A completed local fork has inherited messages, but no started provider session.
            # Hold model persistence open and verify every competing mutation is blocked.
            picker=pane.locator('.pane-model-menu')
            picker.locator('summary').click()
            picker.locator('[data-action=select-model][data-value=fixture-model]').click()
            page.wait_for_function("typeof window.__releaseModel==='function'")
            expect(draft).to_be_disabled()
            expect(transcript.locator('[data-action=branch-message]').first).to_be_hidden()
            expect(transcript.locator('[data-action=branch-message]').first).to_be_disabled()
            expect(menu.locator('[data-action=duplicate-conversation]')).to_be_disabled()
            menu.locator('[data-action=duplicate-conversation]').evaluate("el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true}))")
            assert page.evaluate("window.__forks.length")==2 # one rejected, one successful
            expect(dialog).to_have_count(0)
            page.evaluate("window.__releaseModel()")
            expect(picker.locator('summary')).to_contain_text('Fixture model')
            page.keyboard.press('Escape')

            # Conversely, while the fork is being saved, model selection and sending must be blocked.
            menu.locator('summary').click()
            menu.locator('[data-action=duplicate-conversation]').click()
            page.evaluate("window.__delayFork=true")
            dialog.locator('.fork-dialog-submit').click()
            page.wait_for_function("window.__forks.length===3")
            expect(draft).to_be_disabled()
            expect(picker.locator('[data-action=select-model][data-value=""]')).to_be_disabled()
            picker.locator('[data-action=select-model][data-value=""]').evaluate("el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true}))")
            assert page.evaluate("window.__modelOptions.length")==1
            draft.evaluate("""n=>{n.value='Race prompt';n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));}""")
            assert page.evaluate("window.__testCounters.sends")==0
            page.evaluate("window.__delayFork=false;window.__releaseFork()")
            expect(dialog).to_have_count(0)
            expect(transcript.locator('.fork-origin')).to_contain_text('Duplicated chat')

            page.locator('[data-session="minh-1"]').click()
            expect(transcript.locator("[data-message-id]")).to_have_count(4)
            user=transcript.locator('[data-message-id="next-user"]')
            user.hover()
            user.locator('[data-action="branch-message"]').click()
            expect(dialog).to_contain_text("before this request")
            expect(dialog).to_contain_text("2 messages")
            dialog.locator(".fork-dialog-submit").click()
            expect(transcript.locator("[data-message-id]")).to_have_count(2)
            page.locator('[data-session="minh-1"]').click()
            menu.locator("summary").click()
            menu.locator('[data-action="duplicate-conversation"]').click()
            expect(dialog).to_contain_text("4 messages")
            dialog.locator(".fork-dialog-submit").click()
            expect(transcript.locator("[data-message-id]")).to_have_count(4)
            expect(transcript.locator(".fork-origin")).to_contain_text("Duplicated chat")
            assert page.evaluate("!('throughMessageId' in window.__forks.at(-1))")
            assert page.evaluate("window.__testCounters.sends")==0
            data=page.evaluate("JSON.parse(localStorage.getItem('clawen-test-store'))")
            assert data['sessions'][0]['providerSessionId']=='private-source-provider'
            assert len(data['messages']['minh-1'])==4
            copies=[s for s in data['sessions'] if s.get('forkMode')]
            assert len(copies)==4 and all(not s['providerSessionId'] and not s.get('teamManaged') for s in copies)
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            expect(transcript.locator(".fork-origin")).to_contain_text("Duplicated chat")
            expect(transcript.locator("[data-message-id]")).to_have_count(4)
            page.locator('[data-agent="cat6"]').click()
            menu.locator("summary").click()
            expect(menu.locator('[data-action="duplicate-conversation"]')).to_be_disabled()
            expect(menu.locator(".chat-fork-unavailable")).to_contain_text("Team tasks cannot be forked")
            page.locator('[data-agent="orange"]').click()
            menu.locator("summary").click()
            expect(menu.locator('[data-action="duplicate-conversation"]')).to_be_disabled()
            expect(menu.locator(".chat-fork-unavailable")).to_contain_text("Only completed conversations")
            page.locator('[data-agent="cat4"]').click()
            menu.locator("summary").click()
            expect(menu.locator('[data-action="duplicate-conversation"]')).to_be_disabled()
            expect(menu.locator(".chat-fork-unavailable")).to_contain_text("Wait for the current work")
            page.evaluate("localStorage.setItem('clawen.ui.language.v1','vi')")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            page.locator('[data-agent="black"]').click()
            menu.locator("summary").click()
            expect(menu.locator('[data-action="duplicate-conversation"]')).to_have_text("Nhân bản hội thoại")
            assert not errors,errors
            browser.close()
            print("PASS real browser UI branch before/after, duplicate, error/cancel, source unchanged, reload, copy without tool payload, no provider sends, narrow three themes")
    finally:
        server.shutdown()
        server.server_close()


if __name__=="__main__":
    run()
