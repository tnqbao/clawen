"""Project memory CRUD and explicit one-send context with a synthetic binding."""
import functools
import http.server
import threading
from playwright.sync_api import expect, sync_playwright
from lead_chat_team_test import FIXTURE, TEAM_FIXTURE, PROJECT_FIXTURE, ROOT, Handler
from project_conversations_test import CLASSIFIED

MEMORY = r"""
(() => {
 if(window!==window.top)return;
 const api=window.go.main.Runtime;
 let notes=[];
 window.__contextCalls=[];window.__memorySaves=[];
 api.ListProjectMemory=async id=>notes.filter(n=>n.projectId===id).map(n=>({...n}));
 api.SaveProjectMemory=async input=>{
  window.__memorySaves.push({...input});
  const saved={...input,id:input.id||'memory-'+(notes.length+1),revision:input.revision+1};
  notes=notes.filter(n=>n.id!==saved.id);notes.push(saved);return saved;
 };
 api.DeleteProjectMemory=async (p,id,r)=>{notes=notes.filter(n=>!(n.projectId===p&&n.id===id&&n.revision===r));};
 api.ContextCacheStats=async()=>({hits:0,misses:0,entries:0});
 api.SearchProjectHistory=async()=>({hits:[{sessionId:'project-direct',messageId:'source-message',title:'Source decision',role:'assistant',excerpt:'Original <literal> note',revision:'source-hash'}],limited:false});
 api.SendWithContext=async(id,prompt,refs)=>{
  window.__contextCalls.push({id,prompt,refs});
  const now=new Date().toISOString();
  return {id:'context-turn',sessionId:id,user:{id:'user-context',sessionId:id,turnId:'context-turn',role:'user',content:prompt,status:'completed',sequence:1,createdAt:now,updatedAt:now},assistant:{id:'assistant-context',sessionId:id,turnId:'context-turn',role:'assistant',content:'Fixture response',status:'completed',sequence:2,createdAt:now,updatedAt:now}};
 };
})();
"""

def run():
    server=http.server.HTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=ROOT/'frontend'))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=['--no-sandbox','--renderer-process-limit=1','--disable-gpu'])
            page=browser.new_page(viewport={'width':1100,'height':800});errors=[]
            page.on('pageerror',lambda error:errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"+FIXTURE+TEAM_FIXTURE+PROJECT_FIXTURE+CLASSIFIED+MEMORY)
            page.goto(f'http://127.0.0.1:{server.server_port}/',wait_until='domcontentloaded')
            page.wait_for_function('window.__ready?.ready')
            if page.locator('#onboardingDialog[open]').is_visible():page.locator('#onboardingSkip').click()
            group=page.locator('details[data-project-id=fixture-project]')
            if not group.evaluate('el=>el.open'): group.locator(':scope > summary').click()
            group.locator('[data-session=project-direct]').click()
            group.locator('[data-action=project-memory]').click()
            dialog=page.get_by_role('dialog',name='Project memory');expect(dialog).to_be_visible()
            dialog.get_by_role('textbox',name='Note title').fill('Test decision')
            dialog.locator('textarea').fill('Fixture note <literal>')
            dialog.get_by_role('button',name='Save note').click()
            card=dialog.locator('.project-memory-card');expect(card).to_contain_text('Fixture note <literal>')
            card.get_by_role('button',name='Edit').click();dialog.locator('textarea').fill('Revised note')
            dialog.get_by_role('button',name='Save note').click();expect(card).to_contain_text('Revised note')
            card.get_by_role('button',name='Use in Direct chat').click();expect(dialog).to_have_count(0)
            mode=page.locator('.collaboration-summary:visible');expect(mode).to_have_attribute('data-mode','direct')
            attachment=page.locator('.context-attachment:visible');expect(attachment).to_contain_text('Revised note')
            page.set_viewport_size({'width':570,'height':820});expect(attachment).to_be_visible()
            attachment.get_by_role('button',name='Remove').click();expect(attachment).to_have_count(0)
            page.set_viewport_size({'width':1100,'height':800});group.locator('[data-action=project-history-search]').click()
            search=page.get_by_role('dialog',name='Search project history');search.get_by_role('searchbox').fill('decision');search.get_by_role('button',name='Search',exact=True).click()
            search.get_by_role('button',name='Save to memory').click();expect(dialog).to_be_visible();expect(dialog.locator('textarea')).to_have_value('Original <literal> note')
            dialog.get_by_role('button',name='Save note').click();expect(dialog.locator('.project-memory-card')).to_have_count(2)
            assert page.evaluate('window.__memorySaves.at(-1).sourceMessageId')=='source-message'
            old=dialog.locator('.project-memory-card').filter(has_text='Test decision');old.get_by_role('button',name='Delete',exact=True).click();old.get_by_role('button',name='Confirm delete').click()
            expect(dialog.locator('.project-memory-card')).to_have_count(1)
            dialog.locator('.project-memory-card').get_by_role('button',name='Use in Direct chat').click()
            expect(attachment).to_contain_text('Original <literal> note')
            page.locator('[data-part=draft]:visible').fill('Use selected evidence')
            page.locator('[data-action=send]:visible').click()
            page.wait_for_function('window.__contextCalls.length===1',timeout=30000)
            call=page.evaluate('window.__contextCalls[0]');assert call['id']=='project-direct' and call['prompt']=='Use selected evidence' and call['refs'][0]['kind']=='memory',call
            expect(attachment).to_have_count(0)
            assert page.evaluate('window.__testCounters.sends===0 && window.__teamFixture.calls.worker===0')
            assert not errors,errors
            browser.close();print('PASS memory CRUD, chat provenance, explicit Direct context, remove, narrow UI, one context send without Auto or plain Send')
    finally:
        server.shutdown();server.server_close()
if __name__=='__main__':run()
