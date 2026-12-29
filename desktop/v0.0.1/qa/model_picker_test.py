"""Real compiled chat with native model catalog and session APIs injected. No provider calls."""
import functools
import http.server
import threading
from playwright.sync_api import expect, sync_playwright
from runtime_chat_test import ROOT, FIXTURE, Handler

MODEL_FIXTURE = FIXTURE.replace(
    "{id:'claude',name:'Claude Code',installed:false,enabled:true}",
    "{id:'claude',name:'Claude Code',installed:!window.__disabledProviders.includes('claude'),enabled:true}"
).replace(
    "        ListSessions: async id => {",
    """
        ListProviderModelCapabilities: async provider => {
            if (window.__failCatalog) throw new Error('Catalog unavailable');
            return provider==='codex' ? {
                provider,source:'local-cache',models:[
                    {id:'local-model-a',label:'Local Model A',efforts:['low','medium','high'],defaultEffort:'medium',availability:'catalog-listed'},
                    {id:'local-model-b',label:'Local Model B',efforts:[],defaultEffort:'',availability:'catalog-listed'},
                ],fastSupported:false,fastReason:'Unsupported'}
            : {provider,source:'documented',models:[{id:'claude-model-a',label:'Claude model A',efforts:[],defaultEffort:'',availability:'unknown'}],fastSupported:false,fastReason:'Unsupported'};
        },
        SetSessionModelOptions: async (id,model,effort) => {
            (window.__modelWrites ||= []).push({id,model,effort});
            const item=data.sessions.find(s=>s.id===id);
            if (!item || item.providerSessionId || item.status==='running') throw new Error('Started');
            await pause(100);
            if (window.__failModelSave) throw new Error('Could not save');
            item.model=model;item.effort=effort;save();
            return clone(item);
        },
        ListSessions: async id => {"""
).replace(
    "if (!['','/fixture/workspace'].includes(input.workingDir) || input.provider !== 'codex')",
    "if (!['','/fixture/workspace'].includes(input.workingDir) || !['codex','claude'].includes(input.provider))"
).replace(
    "            item.personal = !input.workingDir;",
    "            item.provider=input.provider;item.model=input.model;item.effort=input.effort;\n            item.personal = !input.workingDir;"
).replace(
    "            data.messages[id].push(clone(turn.user),clone(turn.assistant));",
    """            turn.user.model=turn.assistant.model=item.model;
            turn.user.effort=turn.assistant.effort=item.effort;
            item.providerSessionId='provider-'+id;
            data.messages[id].push(clone(turn.user),clone(turn.assistant));"""
)

def main():
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=ROOT/'frontend'))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=['--no-sandbox','--disable-gpu','--renderer-process-limit=1'])
            p=browser.new_page(viewport={'width':1440,'height':850})
            p.add_init_script("""window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);
                window.__holdArrival=true;
                window.addEventListener('message',event=>{
                    if(window.__holdArrival&&event.data?.type==='clawen-agent-ready'){
                        window.__arrival={data:event.data,source:event.source};
                        event.stopImmediatePropagation();
                    }
                },true);"""+MODEL_FIXTURE)
            errs=[]
            p.on('pageerror',lambda e:errs.append(str(e)))
            base=f'http://127.0.0.1:{server.server_port}/'
            p.goto(base,wait_until='domcontentloaded')
            p.wait_for_function('window.__ready?.ready')
            pane=p.locator('.pane-focused')
            pick=pane.locator('.pane-model-menu')
            summary=pick.locator('summary')
            draft=pane.locator('[data-part=draft]')
            expect(summary).to_contain_text('Default model')
            draft.fill('draft before model save')
            summary.click()
            search=pick.locator('.model-search')
            expect(search).to_be_focused()
            search.fill('Local Model A')
            expect(pick.locator('.model-choices button')).to_have_count(1)
            search.press('ArrowDown')
            expect(pick.locator('[data-value=local-model-a]')).to_be_focused()
            p.keyboard.press('Enter')
            expect(summary).to_contain_text('Local Model A')
            expect(pick.locator('.model-effort')).to_be_visible()
            slider=pick.locator('.model-effort-slider')
            expect(slider).to_have_attribute('max','3')
            expect(slider).to_have_attribute('aria-valuetext','Default · Medium')
            slider.focus()
            slider.press('ArrowRight')
            expect(summary).to_contain_text('Low')
            expect(slider).to_have_attribute('aria-valuetext','Low')
            expect(slider).to_be_focused()
            slider.press('ArrowUp')
            expect(summary).to_contain_text('Medium')
            expect(slider).to_have_attribute('aria-valuetext','Medium')
            slider.press('Home')
            expect(slider).to_have_attribute('aria-valuetext','Default · Medium')
            assert p.evaluate("window.__modelWrites.at(-1).effort")==''

            # Pointer drag commits the exact supported level, not intermediate values.
            box=slider.bounding_box()
            count=p.evaluate('window.__modelWrites.length')
            p.mouse.move(box['x']+7,box['y']+box['height']/2)
            p.mouse.down()
            p.mouse.move(box['x']+box['width']-4,box['y']+box['height']/2,steps=6)
            p.mouse.up()
            expect(summary).to_contain_text('High')
            assert p.evaluate("window.__modelWrites.length")==count+1
            assert p.evaluate("window.__modelWrites.at(-1).effort")=='high'
            expect(draft).to_have_value('draft before model save')
            p.keyboard.press('Escape')
            expect(pick).not_to_have_attribute('open','')
            p.reload(wait_until='domcontentloaded')
            p.wait_for_function('window.__ready?.ready')
            expect(summary).to_contain_text('Local Model A · High')
            # Selecting the already-selected model does not clear its effort.
            summary.click()
            pick.locator('[data-action=select-model][data-value=local-model-a]').click()
            expect(summary).to_contain_text('Local Model A · High')
            p.keyboard.press('Escape')
            expect(draft).to_have_value('draft before model save')

            summary.click()
            search.fill('')
            p.evaluate('window.__failModelSave=true')
            slider.focus()
            slider.press('Home')
            p.wait_for_function("!document.querySelector('.model-effort-slider').disabled")
            expect(summary).to_contain_text('High')
            expect(slider).to_have_attribute('aria-valuetext','High')
            assert p.evaluate("window.__modelWrites.at(-1).effort")==''
            pick.locator('[data-value=local-model-b]').click()
            expect(summary).to_contain_text('Local Model A · High')
            p.wait_for_function("!document.querySelector('.pane-model-menu [data-value=local-model-b]').disabled")
            p.evaluate('window.__failModelSave=false')
            p.keyboard.press('Escape')

            # Queued send cannot change options. Cancellation retains the draft and setting.
            pane.locator('[data-action=send]').click()
            expect(pane.locator('[data-queued-prompt]')).to_be_visible()
            summary.click()
            expect(pick.locator('[data-value=local-model-a]')).to_be_disabled()
            expect(slider).to_be_disabled()
            p.keyboard.press('Escape')
            pane.locator('[data-action=cancel]').click()
            expect(draft).to_have_value('draft before model save')
            expect(summary).to_contain_text('Local Model A · High')
            draft.fill('fast')
            pane.locator('[data-action=send]').click()
            p.wait_for_function('window.__arrival',timeout=35000)
            p.evaluate("window.__holdArrival=false;window.dispatchEvent(new MessageEvent('message',window.__arrival))")
            p.wait_for_function("window.__testCounters.sends===1",timeout=35000)
            expect(pane.locator('.pane-transcript')).to_contain_text('complete')
            p.wait_for_function("JSON.parse(localStorage.getItem('clawen-test-store')).sessions[0].providerSessionId")
            summary.click()
            expect(pick.locator('.model-note')).to_contain_text('This session has started')
            expect(pick.locator('[data-action=select-model][data-value=""]')).to_be_disabled()
            expect(slider).to_be_disabled()
            saved=p.evaluate("JSON.parse(localStorage.getItem('clawen-test-store')).messages['minh-1'].at(-1)")
            assert (saved['model'],saved['effort'])==('local-model-a','high')
            pick.locator('[data-action=new-model-chat]').click()
            expect(summary).to_contain_text('Default model')
            pane.locator('[data-part=provider-choice]').click()
            pane.locator('[data-action=pick-provider][data-value=claude]').click()
            summary.click()
            expect(pick.locator('[data-value=claude-model-a]')).to_be_visible()
            expect(pick.locator('[data-value=claude-model-a]')).to_contain_text('Access unverified')
            pick.locator('[data-value=claude-model-a]').click()
            expect(summary).to_contain_text('Claude model A')
            expect(pick.locator('.model-effort')).not_to_be_visible()
            p.keyboard.press('Escape')
            pane.locator('[data-part=provider-choice]').click()
            pane.locator('[data-action=pick-provider][data-value=codex]').click()
            expect(summary).to_contain_text('Default model')
            summary.click()
            pick.locator('[data-value=local-model-a]').click()
            slider.focus()
            slider.press('End')
            expect(slider).to_have_attribute('aria-valuetext','High')
            slider.press('ArrowLeft')
            expect(slider).to_have_attribute('aria-valuetext','Medium')
            p.keyboard.press('Escape')
            expect(p.locator('#toast')).not_to_be_visible()

            for theme in ('light','dark','dracula'):
                p.evaluate("async mode=>(await import('/theme.js')).setTheme(mode)",theme)
                for width in (1440,570,390,320):
                    p.set_viewport_size({'width':width,'height':820})
                    summary.click()
                    menu=pick.locator('.model-options')
                    expect(menu).to_be_visible()
                    assert menu.evaluate("el=>{const b=el.getBoundingClientRect(),p=el.closest('.chat-pane').getBoundingClientRect();return b.left>=p.left-1&&b.right<=p.right+1&&b.top>=p.top-1}"),(theme,width,menu.bounding_box())
                    expect(slider).to_be_visible()
                    assert slider.evaluate("el=>{const a=el.getBoundingClientRect(),b=el.closest('.model-options').getBoundingClientRect();return a.left>=b.left&&a.right<=b.right}")
                    if width==390: p.screenshot(path=f'/tmp/clawen-model-picker-{theme}-390.png')
                    p.keyboard.press('Escape')
            summary.click()
            pick.locator('[data-action=select-model][data-value=""]').click()
            p.keyboard.press('Escape')
            p.evaluate("window.__failCatalog=true;window.dispatchEvent(new Event('clawen:providers-changed'))")
            summary.click()
            expect(pick.locator('.model-note')).to_contain_text('Could not check')
            expect(pick.locator('[data-action=select-model][data-value=""]')).to_be_disabled()
            p.keyboard.press('Escape')
            draft.fill('unsent')
            p.reload(wait_until='domcontentloaded')
            p.wait_for_function('window.__ready?.ready')
            expect(draft).to_have_value('unsent')
            expect(summary).to_contain_text('Default model')
            assert not errs, errs
            vi=browser.new_page(viewport={'width':390,'height':820})
            vi.add_init_script("localStorage.setItem('clawen.ui.language.v1','vi');window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"+MODEL_FIXTURE.replace("window.__disabledProviders = [];","window.__disabledProviders = ['codex'];"))
            vi.goto(base,wait_until='domcontentloaded')
            vi.wait_for_function('window.__ready?.ready')
            vi_pick=vi.locator('.pane-focused .pane-model-menu')
            vi_pick.locator('summary').click()
            expect(vi_pick.locator('.model-note')).to_contain_text('CLI chưa khả dụng')
            expect(vi_pick.locator('[data-action=select-model][data-value=""]')).to_be_disabled()
            expect(vi_pick.locator('.model-search')).not_to_be_visible()
            vi.keyboard.press('Escape')
            vi.evaluate("window.__disabledProviders=[];window.dispatchEvent(new Event('clawen:providers-changed'))")
            vi_pick.locator('summary').click()
            expect(vi_pick.locator('.model-search')).to_be_visible()
            vi_pick.locator('[data-value=local-model-a]').click()
            expect(vi_pick.locator('.model-effort')).to_contain_text('Mức suy luận')
            vi_slider=vi_pick.locator('.model-effort-slider')
            expect(vi_slider).to_have_attribute('max','3')
            expect(vi_slider).to_be_enabled()
            vi_slider.focus()
            vi_slider.press('End')
            expect(vi_slider).to_have_attribute('aria-valuetext','Cao')
            expect(vi_pick.locator('summary')).to_contain_text('Cao')
            vi.screenshot(path='/tmp/clawen-model-picker-vi-390.png')
            browser.close()
            print('PASS real model picker: search, keyboard, persist model/effort, save failure, queued lock, snapshot, started lock, provider switch, catalog failure, 3 themes and 320px')
    finally:
        server.shutdown()

if __name__=='__main__':main()
