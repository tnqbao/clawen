"""Native shell tab strip QA with isolated runtime fixture; no CLI calls."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright, expect
from runtime_chat_test import ROOT, FIXTURE, Handler

TITLE = "Create a very long readme2.md file and document the workspace instructions"


def geometry(tab):
    return tab.evaluate("""node=>{
        const r=node.getBoundingClientRect(),label=node.querySelector('.pane-tab-label'),
            title=label.querySelector('.pane-tab-title'),close=node.querySelector('.pane-tab-close'),
            a=label.getBoundingClientRect(),b=close.getBoundingClientRect();
        return {width:r.width,height:r.height,closeX:b.x-r.x,closeY:b.y-r.y,closeRight:b.right-r.right,
            labelRight:a.right-b.left,titleScroll:title.scrollWidth,titleClient:title.clientWidth,
            titleOverflow:getComputedStyle(title).textOverflow,closeDisplay:getComputedStyle(close).display};
    }""")


def run():
    server = http.server.HTTPServer(("127.0.0.1", 0), functools.partial(Handler,directory=ROOT/"frontend"))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=["--no-sandbox","--disable-gpu","--renderer-process-limit=1"])
            page=browser.new_page(viewport={"width":1440,"height":850})
            errors=[]
            page.on("pageerror",lambda error:errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);"+FIXTURE.replace("Lịch sử Minh",TITLE))
            page.goto(f"http://127.0.0.1:{server.server_port}/",wait_until="domcontentloaded")
            page.wait_for_function("window.__ready?.ready")
            if page.locator("#onboardingDialog[open]").is_visible():page.locator("#onboardingSkip").click()
            strip=page.locator(".pane-focused .pane-tabs")
            page.locator('[data-session="minh-1"]').click()
            tab=strip.locator(".pane-tab.tab-active")
            # Keep the single long tab as the baseline for exact counts.
            while strip.locator(".pane-tab:not(.tab-active)").count():
                strip.locator(".pane-tab:not(.tab-active) .pane-tab-close").first.click()
            expect(tab.locator('[role=tab]')).to_have_attribute("aria-label",TITLE+" · Ready")
            expect(tab.locator('.pane-tab-close')).to_have_attribute("title","Close chat "+TITLE+" (Ctrl/⌘+W)")
            baseline=geometry(tab)
            assert baseline["closeRight"]<=0 and baseline["closeY"]>=0 and baseline["labelRight"]<=1,baseline
            assert baseline["titleScroll"]>baseline["titleClient"] and baseline["titleOverflow"]=="ellipsis",baseline
            tab.locator(".pane-tab-close").hover()
            assert geometry(tab)==baseline
            page.screenshot(path="/tmp/clawen-tabs-light.png")
            # Open several unsent drafts. Tab width remains stable; active item scrolls into view.
            for index in range(5):
                page.locator(".pane-focused [data-part=draft]").fill(f"unsent {index}")
                page.locator(".pane-focused [data-action=new-tab]").click()
            expect(strip.locator(".pane-tab")).to_have_count(6)
            page.set_viewport_size({"width":570,"height":720})
            page.wait_for_function("document.querySelector('.pane-focused .pane-tabs').scrollWidth>document.querySelector('.pane-focused .pane-tabs').clientWidth")
            strip.locator(".pane-tab").last.locator("[role=tab]").click()
            assert strip.evaluate("n=>n.scrollLeft")>0
            assert strip.locator(".tab-clipped .pane-tab-close:visible").count()==0
            assert strip.locator(".tab-active").evaluate("n=>n.getBoundingClientRect().right<=n.parentElement.getBoundingClientRect().right+1")
            theme_shots=[]
            for theme in ("dark","dracula","light"):
                page.evaluate("theme=>document.documentElement.dataset.theme=theme",theme)
                last=strip.locator(".tab-active");before=geometry(last)
                last.locator('.pane-tab-close').hover()
                assert geometry(last)==before and before["closeRight"]<=0 and before["closeDisplay"]=="grid",before
                path="/tmp/clawen-tabs-narrow-"+theme+".png"
                page.screenshot(path=path)
                theme_shots.append(path)
            strip.evaluate("n=>n.scrollLeft=0")
            strip.locator(".pane-tab").first.locator("[role=tab]").click()
            expect(strip.locator(".tab-active .pane-tab-title")).to_have_text(TITLE)
            strip.locator(".tab-active .pane-tab-close").click()
            expect(strip.locator(".pane-tab")).to_have_count(5)
            assert page.evaluate("window.__testCounters.sends")==0
            assert not errors,errors
            browser.close()
            print("PASS stable close position, title ellipsis/tooltip, narrow horizontal overflow, three themes, tab switch and closing; no provider sends")
    finally:
        server.shutdown()
        server.server_close()


if __name__=="__main__":run()
