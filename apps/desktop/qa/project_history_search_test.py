"""Project history search UI, with a synthetic native binding and no provider calls."""
import functools
import http.server
import threading
from playwright.sync_api import expect, sync_playwright
from lead_chat_team_test import FIXTURE, TEAM_FIXTURE, PROJECT_FIXTURE, ROOT, Handler
from project_conversations_test import CLASSIFIED

SEARCH_FIXTURE = """
(() => {
    if (window !== window.top) return;
    window.__historySearchCalls = [];
    window.go.main.Runtime.SearchProjectHistory = async input => {
        window.__historySearchCalls.push(input);
        return { hits: [{ sessionId:'project-direct', messageId:'fixture-message', title:'Inspect project', role:'assistant', excerpt:'Điều phối <script>literal</script>' }], limited:true };
    };
})();
"""


def run():
    server = http.server.HTTPServer(('127.0.0.1',0), functools.partial(Handler,directory=ROOT/'frontend'))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=['--no-sandbox','--renderer-process-limit=1','--disable-gpu'])
            page=browser.new_page(viewport={'width':1100,'height':800})
            errors=[]
            page.on('pageerror',lambda error:errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"+FIXTURE+TEAM_FIXTURE+PROJECT_FIXTURE+CLASSIFIED+SEARCH_FIXTURE)
            page.route('**/office/**',lambda route:route.fulfill(status=200,content_type='text/html',body=''))
            page.goto(f'http://127.0.0.1:{server.server_port}/')
            page.wait_for_function('window.__ready?.ready')
            if page.locator('#onboardingDialog[open]').is_visible(): page.locator('#onboardingSkip').click()
            page.locator('[data-action=project-history-search][data-project=fixture-project]').click()
            dialog=page.get_by_role('dialog',name='Search project history')
            expect(dialog).to_be_visible()
            expect(dialog.get_by_role('button',name='Search',exact=True)).to_be_disabled()
            dialog.get_by_role('searchbox').fill('dieu phoi')
            dialog.get_by_role('searchbox').press('Enter')
            result=dialog.locator('.project-history-result')
            expect(result).to_contain_text('Điều phối <script>literal</script>')
            expect(result.locator('script')).to_have_count(0)
            expect(dialog.get_by_role('status')).to_contain_text('Results are limited')
            assert page.evaluate('window.__historySearchCalls')==[{'projectId':'fixture-project','query':'dieu phoi'}]
            page.set_viewport_size({'width':570,'height':820})
            expect(result).to_be_visible()
            result.click()
            expect(dialog).to_have_count(0)
            expect(page.locator('.pane-tab-label[aria-selected=true]')).to_contain_text('Inspect project')
            assert page.evaluate('window.__testCounters.sends===0 && window.__teamFixture.calls.worker===0')
            assert not errors,errors
            browser.close()
            print('PASS project scope, literal result, explicit source navigation, narrow dialog; zero provider calls')
    finally:
        server.shutdown()
        server.server_close()

if __name__=='__main__': run()
