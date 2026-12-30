"""Exercise bounded UI updates and durable drafts through the actual native-shell browser fixture."""
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright, expect

from runtime_chat_test import ROOT, FIXTURE, Handler
from workspace_ux_test import POPULATED, SECOND, LIFECYCLE
from tool_activity_group_test import FIXTURE_TOOLS


def run():
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT/"frontend"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-gpu", "--renderer-process-limit=1"])
            page = browser.new_page(viewport={"width":1440, "height":850})
            page.set_default_timeout(5000)
            errors=[]
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.route("**/office/**", lambda route: route.fulfill(status=200, content_type="text/html", body=""))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');")
            page.add_init_script("if(window===window.top){"+POPULATED+SECOND+LIFECYCLE+"}\n"+FIXTURE+FIXTURE_TOOLS)
            url = f"http://127.0.0.1:{server.server_port}/"
            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_function("window.__runtimeReady?.ready")
            if page.locator("#onboardingDialog[open]").is_visible():
                page.locator("#onboardingSkip").click()

            pane = page.locator(".pane-focused")
            transcript = pane.locator(".pane-transcript")
            tools = transcript.locator(".runtime-tools")
            expect(tools).to_be_visible()
            draft = pane.locator("[data-part=draft]")
            draft.focus()
            page.evaluate("""() => {
                window.__draftWrites=0; window.__statusMounts=0; window.__presencePosts=0; window.__toolReplaces=0;
                const store=Storage.prototype.setItem;
                Storage.prototype.setItem=function(key,value) {
                    if(key==='clawen.ui.pane-drafts.v1')window.__draftWrites++;
                    return store.call(this,key,value);
                };
                const replace=Element.prototype.replaceChildren;
                Element.prototype.replaceChildren=function(...children) {
                    if(this.dataset.part==='status'||this.dataset.part==='lead-mode')window.__statusMounts++;
                    return replace.apply(this,children);
                };
                const replaceWith=Element.prototype.replaceWith;
                Element.prototype.replaceWith=function(...children) {
                    if(this.hasAttribute('data-tool-turn'))window.__toolReplaces++;
                    return replaceWith.apply(this,children);
                };
                const office=document.querySelector('#officeFrame').contentWindow;
                const post=office.postMessage;
                office.postMessage=function(message,...rest) {
                    if(message?.type==='clawen-runtime-presence')window.__presencePosts++;
                    return post.call(this,message,...rest);
                };
            }""")
            draft.press_sequentially("draft text")
            expect(pane.locator("[data-action=send]")).to_be_enabled()
            assert page.evaluate("window.__statusMounts")==0
            assert page.evaluate("window.__presencePosts")==0
            # Synchronous event burst proves that input does not write storage per character.
            page.evaluate("""() => {
                window.__draftWrites=0;
                const input=document.querySelector('.pane-focused [data-part=draft]');
                for (let i=0;i<24;i++) {
                    input.value='draft '+i;
                    input.dispatchEvent(new Event('input',{bubbles:true}));
                }
                if(window.__draftWrites!==0) throw new Error('Draft wrote synchronously');
            }""")
            page.wait_for_function("window.__draftWrites===1")
            assert page.evaluate("JSON.parse(localStorage.getItem('clawen.ui.pane-drafts.v1'))['session:qa-review']")=='draft 23'
            draft.fill("pagehide flush")
            page.evaluate("window.dispatchEvent(new Event('pagehide'))")
            assert page.evaluate("JSON.parse(localStorage.getItem('clawen.ui.pane-drafts.v1'))['session:qa-review']")=='pagehide flush'
            draft.fill("navigation flush")
            page.locator('[data-agent="orange"]').click()
            assert page.evaluate("JSON.parse(localStorage.getItem('clawen.ui.pane-drafts.v1'))['session:qa-review']")=='navigation flush'
            page.locator('[data-agent="cat4"]').click()
            expect(draft).to_have_value("navigation flush")
            draft.fill("")
            expect(pane.locator("[data-action=send]")).to_be_disabled()

            tools.locator(":scope > summary").click()
            group = tools.locator(".runtime-repeated-tools").first
            group.locator(":scope > summary").click()
            failed = tools.locator(".runtime-tool-detail").filter(has=page.locator(".runtime-tool-row[data-tool-status=failed]"))
            failed.locator(":scope > summary").click()
            failed.locator(":scope > summary").focus()
            page.evaluate("""() => {
                const transcript=document.querySelector('.pane-focused .pane-transcript');
                window.__originalTranscript=transcript.firstElementChild;
                window.__originalContent=transcript.querySelector('[data-role=assistant] .runtime-content');
                window.__focusedTool=document.activeElement.closest('[data-tool-detail]').dataset.toolDetail;
                transcript.scrollTop=0;
                window.__toolReplaces=0; window.__presencePosts=0;
                for(let i=20;i<50;i++)window.__emitTool(i,'generic','tool','completed');
            }""")
            expect(tools.locator(":scope > summary")).to_contain_text("45 steps")
            assert page.evaluate("window.__toolReplaces")==1
            assert page.evaluate("window.__presencePosts")<=1
            assert page.evaluate("""() => {
                const transcript=document.querySelector('.pane-focused .pane-transcript');
                return transcript.firstElementChild===window.__originalTranscript
                    && transcript.querySelector('[data-role=assistant] .runtime-content')===window.__originalContent
                    && transcript.scrollTop===0
                    && document.activeElement.closest('[data-tool-detail]')?.dataset.toolDetail===window.__focusedTool;
            }""")
            expect(group).to_have_attribute("open","")
            expect(failed).to_have_attribute("open","")
            draft.fill("close and restore")
            pane.locator(".pane-tab.tab-active .pane-tab-close").click()
            assert page.evaluate("JSON.parse(localStorage.getItem('clawen.ui.pane-drafts.v1'))['session:qa-review']")=='close and restore'
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.__runtimeReady?.ready")
            page.locator('[data-agent="cat4"]').click()
            expect(draft).to_have_value("close and restore")
            assert page.evaluate("window.__testCounters.sends")==0
            assert not errors,errors
            browser.close()
            print("PASS draft burst coalescing, exact storage/pagehide/navigation flush, no composer/office rebuild on typing, 30 tool events -> one targeted update, stable transcript/response/focus/scroll/folds")
    finally:
        server.shutdown()
        server.server_close()


if __name__=="__main__":
    run()
