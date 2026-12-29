from pathlib import Path
import contextlib, functools, http.server, threading, time, json
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
server=http.server.HTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=root/'frontend'))
threading.Thread(target=server.serve_forever,daemon=True).start()
errors=[]
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,args=['--no-sandbox','--renderer-process-limit=1','--disable-gpu'])
    page=browser.new_page(viewport={'width':1440,'height':850},device_scale_factor=1)
    page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('response',lambda r: errors.append(str(r.status)+' '+r.url) if r.status>=400 else None)
    page.goto(f'http://127.0.0.1:{server.server_port}/',wait_until='domcontentloaded')
    page.wait_for_function("document.querySelector('#officeStatus').textContent==='Mô phỏng'",timeout=90000)
    page.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo.stats().assetsReady",timeout=90000)
    page.screenshot(path=str(root/'qa/desktop-default.png'))
    def stat():return page.evaluate("document.querySelector('#officeFrame').contentWindow.clawenDemo.stats()")
    def layout():return page.evaluate("Object.fromEntries([...document.querySelectorAll('[data-panel]')].map(e=>[e.dataset.panel,{x:e.getBoundingClientRect().x,w:e.getBoundingClientRect().width,hidden:e.hidden}]))")
    base=layout(); print("BASE",base,stat(),flush=True)
    assert base['conversations']['x']<base['office']['x']<base['chat']['x']
    page.locator('#draft').fill('Unsent planner draft')
    # Resize separator and verify logical widths, then switch agent and retain draft.
    sep=page.locator('#splitter-0'); box=sep.bounding_box()
    page.mouse.move(box['x']+2,box['y']+box['height']/2);page.mouse.down();page.mouse.move(box['x']+65,box['y']+box['height']/2,steps=9);page.mouse.up()
    a=layout();print("RESIZED",a,flush=True);assert a['conversations']['w']>base['conversations']['w']+20
    page.locator('[data-agent=orange]').click();assert 'Cam' in page.locator('#chatName').inner_text()
    page.locator('#draft').fill('Unsent coder draft')
    page.locator('[data-agent=black]').click();assert page.locator('#draft').input_value()=='Unsent planner draft'
    # Explicit office selection must bind the agent, not cause a reload.
    page.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo.getState().length===6")
    page.evaluate("document.querySelector('#officeFrame').contentWindow.clawenDemo.select('cat4')")
    page.wait_for_function("document.querySelector('#chatName').textContent.includes('Mướp')")
    page.locator('[data-agent=black]').click();assert page.locator('#draft').input_value()=='Unsent planner draft'
    page.evaluate("document.querySelector('#officeFrame').contentWindow.clawenDemo.setZoom(2,480,143)")
    frames_before=stat()['frames']
    def appearance():
        page.locator('#settingsButton').click()
        page.locator('[data-section=appearance]').click()
        page.locator('[data-layout-settings]').wait_for(state='visible')
    def back():
        page.locator('#settingsBack').click()
    appearance();page.locator('[data-move=office][data-delta="1"]').click();back()
    assert layout()['chat']['x']<layout()['office']['x']
    appearance();page.locator('[data-show=office]').uncheck();back()
    assert layout()['office']['hidden']
    appearance();page.locator('[data-show=office]').check();back()
    assert not layout()['office']['hidden']
    page.wait_for_timeout(250)
    assert stat()['zoom']==2 and stat()['frames']>=frames_before
    assert page.locator('#draft').input_value()=='Unsent planner draft'
    appearance();page.locator('#resetLayout').click();back()
    assert layout()['office']['x']<layout()['chat']['x']
    page.evaluate("document.querySelector('#officeFrame').contentWindow.clawenDemo.setZoom(1)")
    # Re-enable default and open settings (no credentials).
    page.locator('#modelButton').click();assert 'Chưa kết nối desktop' in page.locator('#providerSettingsPage').inner_text();page.keyboard.press('Escape')
    page.locator('#sendButton').click();assert 'chưa có kết nối AI' in page.locator('#toast').inner_text()
    assert page.locator('#draft').input_value()=='Unsent planner draft'
    page.locator('#draft').fill('')
    page.wait_for_timeout(500)
    page.screenshot(path=str(root/'qa/desktop-final.png'))
    page.set_viewport_size({'width':1000,'height':650});page.wait_for_timeout(450)
    print("SMALL",layout(),flush=True); assert page.evaluate("document.querySelector('#workspace').scrollWidth<=document.querySelector('#workspace').clientWidth+2")
    page.screenshot(path=str(root/'qa/small.png'))
    print('ERRORS',errors,flush=True);assert not errors
    print('PASS: office ready, resize, reorder, hide/restore, agent chat, draft, disconnected provider, no AI call, compact layout',flush=True)
    browser.close()
server.shutdown()
