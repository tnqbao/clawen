"""Check actual compact composer alignment against a scrolling transcript."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright
from model_picker_test import MODEL_FIXTURE, ROOT, Handler

def run():
    server=http.server.HTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=ROOT/'frontend'))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=['--no-sandbox','--disable-gpu','--renderer-process-limit=1'])
            page=browser.new_page(viewport={'width':1440,'height':820})
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"+MODEL_FIXTURE)
            page.goto(f'http://127.0.0.1:{server.server_port}/');page.wait_for_function('window.__ready?.ready')
            if page.locator('#onboardingDialog[open]').is_visible(): page.locator('#onboardingSkip').click()
            if not page.locator('[data-session="minh-1"]').is_visible(): page.locator('[data-agent-toggle=black]').click()
            page.locator('[data-session="minh-1"]').click()
            page.wait_for_function("document.querySelector('.pane-transcript')?.innerText.includes('Historical answer')")
            page.evaluate("""() => {
                const tx=document.querySelector('.transcript-inner');const original=tx.querySelector('[data-role=assistant]');
                for(let i=0;i<13;i++){const item=original.cloneNode(true);item.removeAttribute('data-message-id');item.querySelector('.runtime-content').textContent='Fixture response '+(i+1);tx.insertBefore(item,original)}
            }""")
            for width in (1440,1100,570):
                page.set_viewport_size({'width':width,'height':820})
                page.wait_for_function("""() => {const el=document.querySelector('.pane-focused');const a=el.querySelector('.transcript-inner').getBoundingClientRect(),c=el.querySelector('.pane-composer').getBoundingClientRect();return c.width>0&&Math.abs(c.left-a.left)<=1&&Math.abs(c.right-a.right)<=1;}""")
                metrics=page.evaluate("""() => {const el=document.querySelector('.pane-focused');const tx=el.querySelector('.pane-transcript'),a=el.querySelector('.transcript-inner').getBoundingClientRect(),c=el.querySelector('.pane-composer').getBoundingClientRect();return {height:c.height,scroll:tx.scrollHeight>tx.clientHeight,left:c.left-a.left,right:c.right-a.right}}""")
                assert metrics['scroll'] and metrics['height']<=105, metrics
                assert abs(metrics['left'])<=1 and abs(metrics['right'])<=1, metrics
                page.locator('.pane-focused').screenshot(path=f'/tmp/clawen-chat-aligned-{width}.png')
                print('PASS',width,metrics)
            browser.close()
    finally:server.shutdown()

if __name__=='__main__':run()
