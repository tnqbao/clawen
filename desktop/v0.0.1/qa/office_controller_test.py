"""A single native Office projection owns header and roster publication."""

import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright

from runtime_chat_test import Handler, ROOT

FIXTURE = """
<div class="office-caption"></div><div id="officeStatus"></div><div id="activityText"></div>
<button id="maximizeOffice"></button><iframe id="officeFrame" src="/office-controller-frame"></iframe>
<script type="module">
import { OfficeWindowController } from '/office-window-client.js';
window.received = [];
window.opened = [];
window.updated = [];
window.go = {main:{OfficeWindow:{
 Active:async()=>false,Open:async state=>{
    opened.push(structuredClone(state));
    if (window.deferOpen) await new Promise(resolve=>window.finishOpen=resolve);
 },
 Update:async state=>updated.push(structuredClone(state)),Dock:async()=>{}
}}};
window.runtime = {EventsOn:(name, callback)=>{window.nativeEvent=callback;return ()=>{}}};
window.controller = new OfficeWindowController(document.getElementById('officeFrame'), {
 change:()=>{},select:()=>{},arrived:()=>{},notice:()=>{}
});
window.roster = [{id:'a',name:'A',avatar:'black',openChats:0,status:'idle'},
 {id:'b',name:'B',avatar:'orange',openChats:1,status:'idle'}];
window.team = {sequence:1,tasks:[{id:'task',runId:'run',leadId:'b',workerId:'a',
 status:'running',attemptId:'attempt'}],events:[]};
window.postTeam = value=>window.dispatchEvent(new CustomEvent('clawen:team-office-state',{detail:value}));
</script>
"""

FRAME = """
<script>
window.messages=[];
addEventListener('message', event=>messages.push(event.data));
window.signalReady=()=>parent.postMessage({type:'clawen-office-ready'},'*');
</script>
"""


def run():
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT / "frontend"))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=["--no-sandbox"])
            page = browser.new_page()
            page.route("**/office-controller-fixture", lambda route: route.fulfill(
                status=200, content_type="text/html", body=FIXTURE))
            page.route("**/office-controller-frame", lambda route: route.fulfill(
                status=200, content_type="text/html", body=FRAME))
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(f"http://127.0.0.1:{server.server_port}/office-controller-fixture")
            page.wait_for_function("!!window.controller && typeof document.querySelector('iframe').contentWindow.signalReady === 'function'")
            count = "document.querySelector('iframe').contentWindow.messages.filter(x=>x.type==='clawen-runtime-presence').length"
            team_count = "document.querySelector('iframe').contentWindow.messages.filter(x=>x.type==='clawen-team-state').length"

            page.evaluate("controller.roster(roster);controller.roster(structuredClone(roster))")
            page.wait_for_function(count + "===1")
            expect(page.locator(".office-caption")).to_have_text("2 agents")
            expect(page.locator("#officeStatus")).to_have_text("1 present")
            page.evaluate("postTeam(team);postTeam(structuredClone(team));controller.roster(structuredClone(roster))")
            # No microtask overwrite: the durable running task remains present.
            expect(page.locator("#officeStatus")).to_have_text("1 working · 1 coordinating")
            expect(page.locator("#activityText")).to_contain_text("A")
            page.wait_for_function(team_count + "===1")
            assert page.evaluate(count) == 1

            page.evaluate("document.querySelector('iframe').contentWindow.signalReady()")
            page.wait_for_function(count + "===2")
            page.wait_for_function(team_count + "===2")

            page.evaluate("controller.detach()")
            page.wait_for_function("opened.length===1")
            page.evaluate("nativeEvent({type:'ready'})")
            page.wait_for_timeout(200)
            assert page.evaluate("updated.length") == 0
            page.evaluate("controller.roster(structuredClone(roster));postTeam(structuredClone(team))")
            assert page.evaluate("updated.length") == 0
            page.evaluate("roster[1]={...roster[1],openChats:2};controller.roster(roster.slice())")
            page.wait_for_function("updated.length===1")
            page.evaluate("controller.roster(structuredClone(roster));nativeEvent({type:'closed'})")
            page.wait_for_function(count + "===3")
            page.wait_for_function(team_count + "===3")
            assert page.evaluate("updated.length") == 1

            # While native Open has not accepted the child, retain the latest
            # desired state even if the ready event arrives before its promise.
            page.evaluate("window.deferOpen=true;void controller.detach()")
            page.wait_for_function("opened.length===2 && !!window.finishOpen")
            page.evaluate("""roster[1]={...roster[1],openChats:3};
                controller.roster(roster.slice());
                controller.summon({type:'clawen-agent-summon',id:'b',token:41});
                nativeEvent({type:'ready'});
                controller.summon({type:'clawen-agent-summon',id:'a',token:42})""")
            page.wait_for_timeout(100)
            assert page.evaluate("updated.length") == 1
            page.evaluate("finishOpen()")
            page.wait_for_function("updated.length===2")
            assert page.evaluate("updated[1].agents[1].openChats") == 3
            assert page.evaluate("updated[1].summon") == {"id": "a", "token": 42}
            page.evaluate("controller.roster(structuredClone(roster))")
            page.wait_for_timeout(100)
            assert page.evaluate("updated.length") == 2

            # Open resolves before ready: do not transmit until the renderer
            # owns the presentation; then send one latest snapshot.
            page.evaluate("nativeEvent({type:'closed'});window.finishOpen=null;void controller.detach()")
            page.wait_for_function("opened.length===3 && !!window.finishOpen")
            page.evaluate("""controller.summon({type:'clawen-agent-summon',id:'b',token:43});
                finishOpen()""")
            page.wait_for_timeout(100)
            assert page.evaluate("updated.length") == 2
            page.evaluate("nativeEvent({type:'ready'})")
            page.wait_for_function("updated.length===3")
            assert page.evaluate("updated[2].summon") == {"id": "b", "token": 43}
            page.evaluate("nativeEvent({type:'closed'})")
            expect(page.locator("#officeStatus")).to_have_text("1 working · 1 coordinating")
            assert not errors, errors
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    print("PASS single Office header, identical roster/team suppression, ready/dock reconciliation, detached publication.")


if __name__ == "__main__":
    run()
