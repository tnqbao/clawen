"""Registered projects/workspaces switch inline, native folder picker mocked."""
import functools
import http.server
import threading
from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import FIXTURE, Handler, ROOT

PROJECTS = """
if (window === window.top) {
    const runtime = window.go.main.Runtime;
    const folders = [
        {id:'workspace-a',projectId:'project-a',name:'Source',path:'/fixture/project/source',legacy:false},
        {id:'workspace-b',projectId:'',name:'Existing folder',path:'/fixture/standalone',legacy:false}
    ];
    runtime.ListProjects = async () => [{id:'project-a',name:'Project A',rootDir:'/fixture/project'}];
    runtime.ListWorkspaces = async () => structuredClone(folders);
    runtime.CreateWorkspace = async input => {
        const folder = {...input,id:'workspace-new',name:'workspace',legacy:false};
        folders.push(folder);
        return structuredClone(folder);
    };
}
"""
def run():
    server = http.server.HTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=ROOT/'frontend'))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=['--no-sandbox','--disable-gpu','--renderer-process-limit=1'])
            page=browser.new_page(viewport={'width':1440,'height':850})
            page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
            page.route('**/office/**',lambda route:route.fulfill(status=200,content_type='text/html',body=''))
            page.add_init_script("window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"+FIXTURE+PROJECTS)
            page.goto(f'http://127.0.0.1:{server.server_port}/')
            page.wait_for_function('window.__ready?.ready')
            if page.locator('#onboardingSkip').is_visible():page.locator('#onboardingSkip').click()
            expect(page.locator('[data-project-id=project-a]')).to_be_visible()
            expect(page.locator('button[data-workspace-id=workspace-a]')).to_be_visible()
            expect(page.locator('button[data-workspace-id=workspace-b]')).to_be_visible()
            page.locator('button[data-workspace-id=workspace-a]').click()
            expect(page.locator('[data-part=workspace-label]').first).to_have_text('source')
            expect(page.locator('button[data-workspace-id=workspace-a]')).to_have_attribute('aria-current','true')
            expect(page.locator('.roster-dialog')).not_to_be_visible()
            page.locator('[data-action=project-add-folder]').first.click()
            expect(page.locator('button[data-workspace-id=workspace-new]')).to_be_visible()
            expect(page.locator('button[data-workspace-id=workspace-new]')).to_have_attribute('aria-current','true')
            expect(page.locator('[data-part=workspace-label]').first).to_have_text('workspace')
            page.screenshot(path=str(ROOT/'qa/project-sidebar-inline.png'))
            expect(page.locator('.project-sidebar-label')).to_have_text('Dự án')
            expect(page.locator('#manageProjects')).to_have_text('Quản lý')
            expect(page.locator('[data-action=project-add-folder]')).to_have_text('Mở thư mục…')
            page.set_viewport_size({'width':390,'height':844})
            page.wait_for_function("document.querySelector('#workspace').classList.contains('workspace-compact')")
            page.locator('#sidebarToggle').click()
            expect(page.locator('#panel-conversations')).to_be_visible()
            expect(page.locator('#manageProjects')).to_be_visible()
            assert page.evaluate('document.querySelector("#conversationList").scrollWidth <= document.querySelector("#conversationList").clientWidth + 1')
            page.locator('#searchInput').fill('workspace')
            expect(page.locator('button[data-workspace-id=workspace-new]')).to_be_visible()
            expect(page.locator('[data-action=project-add-folder]')).to_be_visible()
            page.locator('#searchInput').fill('')
            page.screenshot(path=str(ROOT/'qa/project-sidebar-mobile.png'))

            browser.close()
        print('PASS actual sidebar folders, one-click workspace context and explicit Add folder; no provider call')
    finally:
        server.shutdown()
        server.server_close()
if __name__=='__main__':
    run()
