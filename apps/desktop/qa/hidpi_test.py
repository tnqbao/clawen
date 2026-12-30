from pathlib import Path
import functools,http.server,threading,time
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
class Handler(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
sv=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=root/'frontend'));threading.Thread(target=sv.serve_forever,daemon=True).start()
errors=[]
with sync_playwright() as p:
 b=p.chromium.launch(headless=True,args=['--no-sandbox'])
 pg=b.new_page(viewport={'width':1440,'height':850},device_scale_factor=1)
 pg.on('pageerror',lambda e:errors.append(str(e)));pg.on('response',lambda r: errors.append(str(r.status)+' '+r.url) if r.status>=400 else None)
 pg.goto(f'http://127.0.0.1:{sv.server_port}/',wait_until='domcontentloaded')
 pg.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo?.stats().assetsReady",timeout=90000)
 pg.evaluate("""()=>document.querySelector('#officeFrame').contentWindow.postMessage({type:'clawen-runtime-presence',agents:[{id:'test-agent',name:'Test agent',avatar:'black',openChats:0,status:'running'}]},location.origin)""")
 pg.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo?.getPresence().deskCount===1",timeout=30000)
 def info():return pg.evaluate("""()=>{const f=document.querySelector('#officeFrame'),w=f.contentWindow,c=w.document.querySelector('#office'),r=c.getBoundingClientRect();return {css:[r.width,r.height],backing:[c.width,c.height],ratio:c.width/r.width,...w.clawenDemo.stats()}}""")
 def perf():
  a=info()['frames'];s=time.monotonic();pg.wait_for_timeout(2200);t=time.monotonic()-s;return (info()['frames']-a)/t
 for w,h in [(1440,850),(1920,1016)]:
  pg.set_viewport_size({'width':w,'height':h});pg.wait_for_timeout(500)
  i=info();print('OVERVIEW',w,h,i,'fps',round(perf(),1),flush=True);assert i['ratio']>=1.9 and i['backing'][0]*i['backing'][1]<=4510000
  pg.screenshot(path=str(root/f'qa/hidpi-{w}.png'))
 pg.evaluate("document.querySelector('#officeFrame').contentWindow.clawenDemo.setZoom(4,480,143)")
 pg.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo.stats().hdDraws>0",timeout=15000)
 i=info();print('ZOOM',i,'fps',round(perf(),1),flush=True);assert i['zoom']==4 and i['hdDraws']>0
 pg.screenshot(path=str(root/'qa/hidpi-zoom.png'))
 pg.evaluate("document.querySelector('#officeFrame').contentWindow.clawenDemo.setZoom(1)")
 assert not errors,errors
 b.close()
sv.shutdown()
print('PASS 2x backing at both desktop sizes, native HD clips at zoom, no HTTP/JS errors.')
