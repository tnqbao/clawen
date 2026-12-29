"""Actual compiled composer: one action slot, keyboard, adaptive draft and themes."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright
from runtime_chat_test import ROOT, Handler

class ComposerHandler(Handler):
    def do_GET(self):
        if self.path == "/__composer_fixture__":
            self.send_response(200)
            self.send_header("Content-Type","text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(b"""<!doctype html><html data-theme="light"><head>
<link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/shell.css">
<link rel="stylesheet" href="/runtime-chat.css"></head>
<body class="runtime-live"><main id="fixture" class="pane-workspace" style="width:100%;height:100%;container-type:inline-size"></main></body></html>""")
            return
        super().do_GET()

FIXTURE = """
async () => {
  const {createPaneView, updateComposer}=await import('/runtime-pane-view.js');
  const {handleComposerKey}=await import('/composer-keyboard.js');
  const {setTheme}=await import('/theme.js');
  const view=createPaneView({id:'fixture'});
  document.querySelector('#fixture').append(view.root);
  view.setup.hidden = true;
  const defaults = {provider:{id:'codex',installed:true,enabled:true},pending:false,working:false,enabled:false,
     picking:false,refreshing:false,cancelling:false,queued:false,canCallAgent:false,status:'Ready',installedAny:true};
  const fixture=window.composerFixture={sends:0,stops:0,state:{...defaults},setTheme};
  fixture.update=(state)=>{fixture.state={...defaults,...state};updateComposer(view,fixture.state)};
  const send=()=>{if(fixture.state.enabled)fixture.sends++};
  view.draft.addEventListener('input',()=>updateComposer(view,fixture.state));
  view.draft.addEventListener('keydown',e=>handleComposerKey(e,send));
  view.send.addEventListener('click',send);
  view.cancel.addEventListener('click',()=>fixture.stops++);
  fixture.update({});
}
"""

def main():
    server=http.server.HTTPServer(("127.0.0.1",0),functools.partial(ComposerHandler,directory=ROOT/"frontend"))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])
            page=browser.new_page(viewport={"width":736,"height":600})
            page.goto(f"http://127.0.0.1:{server.server_port}/__composer_fixture__")
            page.evaluate(FIXTURE)
            send=page.locator("[data-part=send]")
            stop=page.locator("[data-part=cancel]")
            draft=page.locator("[data-part=draft]")
            composer=page.locator(".pane-composer")
            expect(send).to_be_disabled()
            expect(stop).not_to_be_visible()
            page.evaluate("composerFixture.update({enabled:true})")
            draft.fill("hello")
            draft.press("End")
            draft.press("Enter")
            draft.press("Shift+Enter")
            assert draft.input_value()=="hello\n\n", repr(draft.input_value())
            assert page.evaluate("composerFixture.sends")==0
            draft.press("Control+Enter")
            draft.press("Meta+Enter")
            draft.evaluate("el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true,bubbles:true,cancelable:true}))")
            draft.evaluate("el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,repeat:true,bubbles:true,cancelable:true}))")
            assert draft.input_value()=="hello\n\n", repr(draft.input_value())
            assert page.evaluate("composerFixture.sends")==2
            height=draft.bounding_box()["height"]
            draft.fill("\n".join(["text"]*13))
            assert draft.bounding_box()["height"] > height
            assert draft.evaluate("el=>getComputedStyle(el).resize")=="none"
            draft.fill("unsent draft")

            for width in (736,390):
                page.set_viewport_size({"width":width,"height":600})
                for theme in ("dark","light","dracula"):
                    page.evaluate("mode=>composerFixture.setTheme(mode)",theme)
                    for status,state in (
                        ("ready",{"enabled":True}),
                        ("queued",{"queued":True,"pending":True}),
                        ("running",{"working":True}),
                        ("stopping",{"working":True,"cancelling":True}),
                        ("failed",{"enabled":True,"status":"Failed"}),
                    ):
                        page.evaluate("state=>composerFixture.update(state)",state)
                        active=page.locator(".pane-send-actions button:visible")
                        expect(active).to_have_count(1)
                        size=active.bounding_box()
                        assert abs(size["width"]-34)<1 and abs(size["height"]-34)<1
                        assert active.evaluate("el=>parseFloat(getComputedStyle(el).borderRadius)>=17 || getComputedStyle(el).borderRadius==='50%'")
                        if status=="queued":expect(stop).to_have_attribute("aria-label","Cancel send")
                        if status=="running":expect(stop).to_have_attribute("aria-label","Stop")
                        if status=="stopping":expect(stop).to_be_disabled()
                        if status in ("queued","running","stopping"):expect(send).not_to_be_visible()
                        assert composer.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
                        if status in ("ready","running"):composer.screenshot(path=f"/tmp/clawen-composer-{width}-{theme}-{status}.png")
            page.evaluate("composerFixture.update({working:true})")
            draft.press("Control+Enter")
            assert draft.input_value()=="unsent draft"
            assert page.evaluate("composerFixture.sends")==2
            stop.click()
            assert page.evaluate("composerFixture.stops")==1
            print("PASS composer single control, accessible stopping/queued/error, keyboard IME, autosize, 736/390 all themes")
            browser.close()
    finally:
        server.shutdown()

if __name__=="__main__":
    main()
