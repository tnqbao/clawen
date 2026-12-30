"""Project-owned chats and internal agent activity never leak into the DM roster."""
import functools
import http.server
import threading
from playwright.sync_api import expect, sync_playwright
from lead_chat_team_test import FIXTURE, TEAM_FIXTURE, PROJECT_FIXTURE, ROOT, Handler

CLASSIFIED = """
(() => {
    if (window !== window.top) return;
    const api = window.go.main.Runtime;
    const original = api.ListSessions;
    api.ListSessions = async id => {
        const rows = await original(id);
        const first = rows.find(s => s.id==='minh-1');
        const direct = {...first, title:'Personal greeting', teamManaged:false, workspaceId:'', projectId:'', teamSource:false};
        const project = {...first, id:'team-source', title:'Review project', teamManaged:false, teamSource:true, updatedAt:'2099-01-01T00:00:00Z',
            workspaceId:'fixture-workspace', projectId:'fixture-project'};
        const directProject = {...project, id:'project-direct', title:'Inspect project', teamSource:false};
        const internal = {...project, id:'team-worker', agentId:'orange', title:'Task: inspect files',
            teamSource:false, teamManaged:true, updatedAt:'2099-01-02T00:00:00Z'};
        return [direct,project,directProject,internal].filter(s=>!id||s.agentId===id);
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
            page.on('pageerror',lambda error: errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"+FIXTURE+TEAM_FIXTURE+PROJECT_FIXTURE+CLASSIFIED)
            page.route('**/office/**',lambda route:route.fulfill(status=200,content_type='text/html',body=''))
            page.goto(f'http://127.0.0.1:{server.server_port}/')
            page.wait_for_function('window.__ready?.ready')
            if page.locator('#onboardingDialog[open]').is_visible():page.locator('#onboardingSkip').click()

            expect(page.locator('.runtime-roster-label')).to_have_text('Direct messages')
            project=page.locator('details[data-project-id=fixture-project]')
            if not project.evaluate('el=>el.open'): project.locator(':scope > summary').click()
            expect(project.locator('[data-session=team-source]')).to_be_visible()
            expect(project.locator('[data-session=project-direct]')).to_be_visible()
            expect(page.locator('.agent-group [data-session=team-source],.agent-group [data-session=team-worker],.agent-group [data-session=project-direct]')).to_have_count(0)
            expect(page.locator('.pane-tab-label[aria-selected=true]')).not_to_contain_text('Task:')
            if not page.locator('.agent-group [data-session=minh-1]').is_visible():
                page.locator('[data-agent-toggle=black]').click()
            expect(page.locator('.agent-group [data-session=minh-1]')).to_be_visible()
            internal=project.locator('[data-team-history=fixture-project]')
            expect(internal.locator('[data-session=team-worker]')).not_to_be_visible()
            internal.locator('summary').click()
            expect(internal.locator('[data-session=team-worker]')).to_be_visible()

            project.locator('[data-session=team-source]').click()
            mode=page.locator('.collaboration-summary:visible')
            expect(mode).to_have_attribute('data-mode','auto')
            mode.click()
            page.get_by_role('button',name='Direct',exact=True).click()
            expect(project.locator('[data-session=team-source]')).to_be_visible()
            expect(page.locator('.agent-group [data-session=team-source]')).to_have_count(0)
            assert page.evaluate('window.__testCounters.sends===0 && window.__teamFixture.calls.worker===0')
            page.reload(wait_until='domcontentloaded')
            page.wait_for_function('window.__ready?.ready')
            expect(project.locator('[data-session=team-source]')).to_be_visible()
            expect(mode).to_have_attribute('data-mode','auto')
            # A normal new project chat uses Auto, not the explicit Team review launcher.
            project.locator('[data-action=project-new-chat]').first.click()
            expect(mode).to_have_attribute('data-mode','auto')
            # DM selection ignores the newer project source and managed transcripts.
            page.locator('.agent-row[data-agent=black]').click()
            expect(page.locator('.pane-tab-label[aria-selected=true]')).to_contain_text('Personal greeting')
            page.locator('.agent-row[data-agent=orange]').click()
            expect(page.locator('.pane-tab-label[aria-selected=true]')).to_contain_text('Cam')
            expect(page.locator('.pane-tab-label[aria-selected=true]')).not_to_contain_text('Task:')
            # Office selection while in a project keeps project context without opening internal task.
            project.locator('[data-session=team-source]').click()
            page.evaluate("""() => {
                const frame = document.querySelector('#officeFrame');
                window.dispatchEvent(new MessageEvent('message', {source: frame.contentWindow, data: {type:'clawen-office-select',id:'orange'}}));
            }""")
            expect(page.locator('.pane-tab-label[aria-selected=true]')).to_contain_text('Cam')
            expect(mode).to_have_attribute('data-mode','auto')
            assert not errors,errors
            browser.close()
            print('PASS durable Team source, direct project chats and internal activity separated from DMs; automatic collaboration for eligible project chat after reload')
    finally:
        server.shutdown()
        server.server_close()
if __name__=='__main__':
    run()
