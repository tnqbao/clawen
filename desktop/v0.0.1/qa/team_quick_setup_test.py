"""One guided path from a draft with an existing folder to a ready team chat."""
import functools
import re
import http.server
import threading

from playwright.sync_api import expect, sync_playwright
from lead_chat_team_test import FIXTURE, TEAM_FIXTURE, PROJECT_FIXTURE, ROOT, Handler
from team_folder_entry_test import EMPTY

QUICK = """
(() => {
    if (window !== window.top) return;
    const api = window.go.main.Runtime;
    const folders = api.ListWorkspaces;
    const agents = api.ListAgents;
    api.ListWorkspaces = async id => [...await folders(id), ...(!id ? [
        {id:'standalone',projectId:'',name:'Quick project',path:'/fixture/Quick project',legacy:false}
    ] : [])];
    api.ListAgents = async () => (await agents()).filter(agent => ['black','orange'].includes(agent.id));
})();
"""

def run():
    server = http.server.HTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=ROOT / 'frontend'))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-gpu', '--renderer-process-limit=1'])
            page = browser.new_page(viewport={'width': 1100, 'height': 780})
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);" + FIXTURE + TEAM_FIXTURE + PROJECT_FIXTURE + EMPTY + QUICK)
            page.route('**/office/**', lambda route: route.fulfill(status=200, content_type='text/html', body=''))
            page.goto(f'http://127.0.0.1:{server.server_port}/')
            page.wait_for_function('window.__ready?.ready')
            if page.locator('#onboardingDialog[open]').is_visible():
                page.locator('#onboardingSkip').click()

            page.locator('[data-new-agent-chat=black]').click()
            page.locator('[data-action=pick-workspace]:visible').click()
            chooser = page.locator('.roster-dialog:visible')
            chooser.locator('.roster-workspace').filter(has_text='Quick project').get_by_role('button', name='Open', exact=True).click()
            expect(page.locator('[data-part=workspace-label]:visible')).to_have_text('Quick project')
            draft = page.locator('[data-part=draft]:visible')
            draft.fill('Review this project')
            mode = page.locator('.lead-mode:visible')
            mode.locator('.collaboration-summary').click()
            mode.get_by_role('button', name='Team', exact=True).click()
            mode.get_by_role('button', name='Set up project').click()

            settings = page.locator('#providerSettingsPage')
            expect(settings.get_by_label('Project name')).to_have_value('Quick project')
            expect(settings.get_by_label('Local folder')).to_have_value('/fixture/Quick project')
            assert page.evaluate('folderCalls.picked') == 0
            settings.get_by_role('button', name='Create and choose team').click()
            expect(settings.get_by_role('checkbox', name='Minh')).to_be_checked()
            expect(settings.get_by_role('checkbox', name='Minh')).to_be_disabled()
            expect(settings.get_by_role('checkbox', name='Cam')).to_be_checked()
            settings.get_by_role('button', name='Save & return to chat').click()

            expect(settings).not_to_be_visible()
            expect(draft).to_have_value('Review this project')
            expect(mode.locator('.collaboration-summary')).to_have_attribute('data-mode', 'team')
            expect(page.locator('[data-action=send]:visible')).to_be_enabled()
            expect(page.locator('[data-project-id=new-project-1]')).to_have_count(1)
            expect(page.locator('[data-project-id=new-project-1] > summary')).to_have_class(re.compile('selected'))
            expect(page.locator('[data-workspace-id=standalone]')).to_have_count(0)
            assert page.evaluate('folderCalls.created===1 && folderCalls.teams===1 && window.__testCounters.sends===0 && window.__teamFixture.calls.worker===0')
            assert page.evaluate("""async () => {
                const {conversationTitle}=await import('/conversation-title.js');
                return conversationTitle('???')==='' && conversationTitle('hi')==='Greeting'
                    && conversationTitle('hơ hơ, kiểm tra dự án?')==='kiểm tra dự án'
                    && [...conversationTitle('a '.repeat(100))].length<=54;
            }""")


            history = page.locator('details[data-team-history]').filter(has=page.locator('[data-session=minh-1]'))
            expect(history).to_be_visible()
            expect(page.locator('[data-project-id=new-project-1] [data-draft-tab]')).to_be_visible()
            expect(page.locator('.agent-group [data-session=minh-1]')).to_have_count(0)
            expect(history.locator('[data-session=minh-1]')).not_to_be_visible()
            history.locator('summary').click()
            expect(history.locator('[data-session=minh-1]')).to_be_visible()
            history.locator('summary').click()
            expect(history.locator('[data-session=minh-1]')).not_to_be_visible()
            page.screenshot(path='/tmp/clawen-team-quick-setup.png')
            assert not errors, errors
            browser.close()
            print('PASS prefilled folder, explicit team selection, draft/mode preserved, compact project and internal chat history; no provider requests')
    finally:
        server.shutdown()
        server.server_close()

if __name__ == '__main__':
    run()

