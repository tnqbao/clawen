"""Browser-level integration tests with the Wails contract injected, no real CLI calls."""

from pathlib import Path
import functools
import http.server
import threading

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = r"""
(() => {
    if (window !== window.top) return;
    const listeners = [];
    const counters = { sessions: 0, messages: 0, sends: 0, picks: 0 };
    const now = () => new Date().toISOString();
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const clone = value => JSON.parse(JSON.stringify(value));
    const session = (id, agentId, title) => ({
        id, agentId, title, provider:'codex', workingDir:'/fixture/workspace',
        providerSessionId:'', status:'idle', createdAt:now(), updatedAt:now()
    });
    const message = (sessionId, turnId, role, content, sequence, status='completed') => ({
        id:turnId+'-'+role, sessionId, turnId, role, content, sequence,
        error:'', status, createdAt:now(), updatedAt:now()
    });
    const seed = {
        sessions: [session('minh-1','black','Lịch sử Minh'), session('cam-1','orange','Lịch sử Cam'), session('trang-1','cat6','Lịch sử Trắng')],
        messages: {
            'minh-1':[message('minh-1','old','user','Historical question',1),
                      message('minh-1','old','assistant','Historical answer',2)],
            'cam-1':[],
            'trang-1':[message('trang-1','review','user','Third conversation',1),message('trang-1','review','assistant','Third response',2)]
        },
        count: 3
    };
    const data = JSON.parse(localStorage.getItem('clawen-test-store') || 'null') || seed;
    const save = () => localStorage.setItem('clawen-test-store', JSON.stringify(data));
    save();
    const emit = event => listeners.forEach(listener => listener(clone(event)));
    const running = new Map();
    const finish = (item, turn, status) => {
        const stored = data.messages[item.id].find(msg=>msg.id===turn.assistant.id);
        stored.status = status;
        item.status = status;
        item.updatedAt = now();
        running.delete(item.id);
        save();
        emit({agentId:item.agentId,sessionId:item.id,turnId:turn.id,kind:'status',status});
    };
    const delta = (item, turn, text) => {
        const stored = data.messages[item.id].find(msg=>msg.id===turn.assistant.id);
        stored.content += text;
        save();
        emit({agentId:item.agentId,sessionId:item.id,turnId:turn.id,kind:'delta',delta:text});
    };
    window.__testCounters = counters;
    window.__disabledProviders = [];
    window.runtime = {EventsOn: (name,cb) => {
        if (name === 'clawen:run-event') listeners.push(cb);
        return () => {};
    }};
    const agents = [
        ['black','Minh','Planner'],['orange','Cam','Developer'],['cat4','Mướp','Reviewer'],
        ['calico','Tam thể','Designer'],['cat5','Siamese','Research'],['cat6','Trắng','Assistant'],
    ].map(([id,name,purpose])=>({id,name,avatar:id,purpose,persona:'',provider:'codex',permissionMode:'read-only',legacy:true,createdAt:now(),updatedAt:now()}));
    window.go = {main:{Runtime:{
        ListAgents: async () => clone(agents),
        ListProjects: async () => [],
        ListWorkspaces: async () => [],
        ListProviders: async () => [
            {id:'codex',name:'Codex',installed:true,enabled:!window.__disabledProviders.includes('codex')},
            {id:'claude',name:'Claude Code',installed:false,enabled:true}
        ],
        ListSessions: async id => {
            counters.sessions++;
            if (id !== '') throw new Error('Expected batch session listing');
            return clone(data.sessions);
        },
        ListMessages: async id => {
            counters.messages++;
            return clone(data.messages[id] || []);
        },
        PickWorkspace: async () => {
            counters.picks++;
            return '/fixture/workspace';
        },
        CreateSession: async input => {
            if (!['','/fixture/workspace'].includes(input.workingDir) || input.provider !== 'codex')
                throw new Error('Workspace/provider mismatch');
            const item = session('session-'+(++data.count),input.agentId,input.title || 'Hội thoại mới');
            item.personal = !input.workingDir;
            item.workingDir = item.personal ? '/fixture/personal' : input.workingDir;
            item.workspaceId = input.workspaceId || '';
            item.projectId = '';
            data.sessions.push(item);
            data.messages[item.id]=[];
            save();
            return clone(item);
        },
        Send: async (id,prompt) => {
            counters.sends++;
            const item = data.sessions.find(s=>s.id===id);
            if (!item) throw new Error('Unknown session');
            const turnID = 'turn-'+(++data.count);
            const sequence = data.messages[id].length;
            const turn = {
                id:turnID,sessionId:id,
                user:message(id,turnID,'user',prompt,sequence+1),
                assistant:message(id,turnID,'assistant','',sequence+2,'running')
            };
            data.messages[id].push(clone(turn.user),clone(turn.assistant));
            item.status = 'running';
            item.updatedAt = now();
            running.set(id,turn);
            save();
            emit({agentId:item.agentId,sessionId:id,turnId:turnID,kind:'status',status:'running'});
            delta(item,turn,'Early ');
            if (prompt === 'fast') {
                delta(item,turn,'<img id="injected"> complete');
                finish(item,turn,'completed');
            }
            await pause(70);
            if (prompt !== 'fast' && prompt !== 'cancel me') {
                setTimeout(() => {
                    if (!running.has(id)) return;
                    if (prompt === 'burst') {
                        for (let index = 0; index < 96; index++) delta(item,turn,'chunk-'+index+' ');
                    } else {
                        delta(item,turn,'late');
                    }
                }, 220);
                setTimeout(() => {
                    if (running.has(id)) finish(item,turn,'completed');
                }, prompt === 'normal minh' ? 20000 : 900);
            }
            return clone(turn);
        },
        Cancel: async id => {
            const item = data.sessions.find(s=>s.id===id), turn = running.get(id);
            if (turn) finish(item,turn,'cancelled');
        }
    }}};
})();
"""

class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def office_modes(page):
    return page.evaluate("""
        Object.fromEntries(document.querySelector('#officeFrame').contentWindow
          .clawenDemo.getState().map(item => [item.id, item.mode]))
    """)


def wait_presence(page, agent, desired):
    page.wait_for_function(
        "([id,mode]) => document.querySelector('#officeFrame').contentWindow.clawenDemo"
        ".getPresence().agents.find(a=>a.id===id)?.desired === mode",
        arg=[agent, desired],
    )


def wait_content(page, text):
    page.wait_for_function(
        "text => document.querySelector('#transcript').textContent.includes(text)",
        arg=text,
    )


def click_layout(scope, action):
    scope.locator('.pane-layout-menu > summary').click()
    scope.locator('[data-action="' + action + '"]').click()


def pane(page, index):
    return page.locator('.chat-pane').nth(index)


def draft(page, index):
    return pane(page, index).locator('[data-part=draft]')


def wait_pane(page, index, content):
    page.wait_for_function(
        "([index,text]) => document.querySelectorAll('.pane-transcript')[index]?.textContent.includes(text)",
        arg=[index, content],
    )


def wait_pane_status(page, index, status):
    page.wait_for_function(
        "([index,text]) => document.querySelectorAll('[data-part=status]')[index]?.textContent.includes(text)",
        arg=[index, status],
    )


def send(page, index, text):
    draft(page,index).fill(text)
    pane(page,index).locator('[data-action=send]').click()


def run():
    server = http.server.HTTPServer(
        ('127.0.0.1', 0), functools.partial(Handler, directory=ROOT / 'frontend')
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    errors = []

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox','--renderer-process-limit=1','--disable-gpu'])
            page = browser.new_page(viewport={'width':1440,'height':850})
            page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
            page.add_init_script("""window.addEventListener('clawen:runtime-ready',e=>window.__ready=e.detail);
                window.__holdArrival = true;
                window.addEventListener('message', event => {
                    if (window.__holdArrival && event.data?.type === 'clawen-agent-ready') {
                        window.__arrival = {data:event.data,source:event.source};
                        event.stopImmediatePropagation();
                    }
                }, true);"""+FIXTURE)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('response', lambda response: errors.append(str(response.status)+' '+response.url)
                    if response.status>=400 else None)
            page.goto(f'http://127.0.0.1:{server.server_port}/',wait_until='domcontentloaded')
            page.wait_for_function("window.__ready?.ready")
            if page.locator('#onboardingDialog[open]').is_visible():
                page.locator('#onboardingSkip').click()
            if not page.locator('[data-session="minh-1"]').is_visible():
                page.locator('[data-agent-toggle=black]').click()
            page.locator('[data-session="minh-1"]').click()
            wait_pane(page,0,'Historical answer')
            assert page.locator('#panel-office').is_hidden()

            # Plain Enter sends; Shift+Enter and IME keep the draft.
            composer = draft(page,0)
            composer.fill('keyboard')
            composer.press('End')
            composer.press('Shift+Enter')
            composer.press('Shift+Enter')
            assert composer.input_value() == 'keyboard\n\n', repr(composer.input_value())
            composer.evaluate("(el) => el.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',isComposing:true,bubbles:true,cancelable:true}))")
            assert page.evaluate('window.__testCounters.sends') == 0
            page.wait_for_function("!document.querySelector('[data-action=send]').disabled", timeout=30000)
            composer.press('Enter')
            assert pane(page,0).locator('[data-queued-prompt]').is_visible()
            assert page.evaluate('window.__testCounters.sends') == 0
            assert composer.input_value() == ''
            assert pane(page,0).locator('[data-action=send]').is_hidden()
            assert pane(page,0).locator('[data-action=cancel]').is_visible()
            pane(page,0).locator('[data-action=cancel]').click()
            assert composer.input_value() == 'keyboard\n\n'
            assert page.evaluate('window.__testCounters.sends') == 0
            composer.press('Enter')
            assert pane(page,0).locator('[data-queued-prompt]').is_visible()
            page.wait_for_function('window.__arrival', timeout=30000)
            page.evaluate("window.__holdArrival=false; window.dispatchEvent(new MessageEvent('message', window.__arrival))")
            page.wait_for_function('window.__testCounters.sends === 1')
            pane(page,0).locator('[data-queued-prompt]').wait_for(state='detached')
            wait_pane(page,0,'keyboard')
            page.wait_for_function("JSON.parse(localStorage.getItem('clawen-test-store')).sessions.find(s=>s.id==='minh-1').status==='completed'")
            wait_pane_status(page,0,'Hoàn thành')
            print('PASS keyboard + immediate queue + cancellation + actual arrival',flush=True)

            # Open an independent real conversation alongside the first.
            click_layout(pane(page,0), 'split-horizontal')
            page.locator('[data-agent-toggle=orange]').click()
            page.locator('[data-session=cam-1]').click()
            assert page.locator('.chat-pane').count()==2
            draft(page,0).fill('draft minh')
            draft(page,1).fill('draft cam')
            assert draft(page,0).input_value()=='draft minh'
            assert draft(page,1).input_value()=='draft cam'

            # New or closed tabs do not leak a draft between independent sessions.
            pane(page,0).locator('[data-action=new-tab]').click()
            draft(page,0).fill('unsent new')
            pane(page,0).locator('.tab-active [data-action=close-tab]').click()
            assert draft(page,0).input_value()=='draft minh'
            assert draft(page,1).input_value()=='draft cam'

            # Actual two simultaneous backend runs, isolated transcripts and cancellation.
            page.locator('#railOffice').click()
            page.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo?.stats().assetsReady")
            page.locator('[data-session=cam-1]').click()
            wait_presence(page,'black','leisure')
            send(page,0,'normal minh')
            send(page,1,'cancel me')
            page.wait_for_function("() => {\n                const progress=document.querySelectorAll('.chat-pane')[0]?.querySelector('.runtime-run-progress[data-drafting=true]');\n                return progress?.textContent.includes('Đang soạn phản hồi') && progress.textContent.includes('Đang làm việc');\n            }", timeout=30000)
            wait_presence(page,'black','work')
            wait_presence(page,'orange','work')
            wait_pane(page,0,'Early ')
            wait_pane(page,1,'cancel me')
            assert 'cancel me' not in pane(page,0).locator('.pane-transcript').inner_text()
            assert 'normal minh' not in pane(page,1).locator('.pane-transcript').inner_text()
            assert pane(page,1).locator('[data-action=send]').is_hidden()
            assert pane(page,1).locator('[data-action=cancel]').is_visible()
            draft(page,1).fill('next unsent draft')
            draft(page,1).press('Enter')
            assert draft(page,1).input_value() == 'next unsent draft'
            pane(page,1).locator('[data-action=cancel]').click()
            assert draft(page,1).input_value() == 'next unsent draft'
            wait_pane_status(page,1,'Đã hủy')
            wait_pane(page,0,'Early late')
            wait_presence(page,'black','leisure')
            wait_presence(page,'orange','ready')
            page.locator('#railOffice').click()

            # Stream 96 token chunks in one burst; visible Markdown updates are coalesced per pane.
            before=page.evaluate('window.__testCounters.messages')
            send(page,0,'burst')
            wait_pane(page,0,'burst')
            page.evaluate("""
                () => {
                    window.__markdownUpdates=0;
                    new MutationObserver(records => {
                        window.__markdownUpdates += records.filter(record =>
                            record.target instanceof HTMLElement && record.target.classList.contains('runtime-content')
                        ).length;
                    }).observe(document.querySelectorAll('.pane-transcript')[0], {childList:true, subtree:true});
                }
            """)
            wait_pane(page,0,'chunk-95')
            assert page.evaluate('window.__markdownUpdates')<=5
            wait_pane_status(page,0,'Hoàn thành')
            assert page.evaluate('window.__testCounters.messages')-before<=2
            assert pane(page,0).locator('.runtime-content').last.inner_text().count('chunk-95')==1

            # Final event can precede RPC settlement. Raw HTML remains literal text.
            send(page,0,'fast')
            wait_pane(page,0,'<img id="injected"> complete')
            assert page.locator('#injected').count()==0
            wait_pane_status(page,0,'Hoàn thành')

            # Third real conversation opens into a third pane, without duplicate sessions.
            click_layout(pane(page,1), 'add-pane')
            page.locator('[data-agent-toggle=cat6]').click()
            page.locator('[data-session=trang-1]').click()
            assert page.locator('.chat-pane').count()==3
            wait_pane(page,2,'Third response')
            assert page.evaluate("document.querySelectorAll('.chat-pane')[1].getBoundingClientRect().x === document.querySelectorAll('.chat-pane')[2].getBoundingClientRect().x")
            assert page.evaluate("document.querySelectorAll('.chat-pane')[1].getBoundingClientRect().y < document.querySelectorAll('.chat-pane')[2].getBoundingClientRect().y")

            # A new personal chat needs a CLI, not an explicit project folder.
            pane(page,2).locator('[data-action=new-tab]').click()
            pane(page,2).locator('[data-part=agent-choice]').click()
            pane(page,2).locator('[data-action=pick-agent][data-value=cat4]').click()
            pane(page,2).locator('[data-part=provider-choice]').click()
            assert pane(page,2).locator('[data-action=pick-provider][data-value=claude]').is_disabled()
            pane(page,2).locator('[data-action=pick-provider][data-value=codex]').click()
            draft(page,2).fill('Review mới')
            assert pane(page,2).locator('[data-action=send]').is_enabled()
            assert pane(page,2).locator('[data-part=workspace-label]').inner_text()=='Cá nhân'
            assert page.evaluate('window.__testCounters.picks')==0
            pane(page,2).locator('[data-action=send]').click()
            page.wait_for_function("document.querySelectorAll('[data-session]').length===4")
            wait_pane(page,2,'Review mới')
            wait_pane_status(page,2,'Hoàn thành')
            assert page.evaluate("JSON.parse(localStorage.getItem('clawen-test-store')).sessions.at(-1).personal")
            assert '/fixture/personal' not in pane(page,2).locator('[data-part=footer]').inner_text()

            # Disabled provider preserves the transcript and blocks new sends, then refresh restores it.
            page.evaluate("window.__disabledProviders=['codex'];window.dispatchEvent(new CustomEvent('clawen:providers-changed'))")
            page.wait_for_function("document.querySelectorAll('.pane-availability:not([hidden])').length===3")
            draft(page,1).fill('draft survives')
            assert pane(page,1).locator('[data-action=send]').is_disabled()
            page.evaluate("window.__disabledProviders=[];window.dispatchEvent(new CustomEvent('clawen:providers-changed'))")
            page.wait_for_function("document.querySelectorAll('.pane-availability:not([hidden])').length===0")

            # Restore all three panes, selected tabs and independent local drafts after reload.
            draft(page,0).fill('left draft')
            draft(page,2).fill('third draft')
            click_layout(pane(page,2), 'split-vertical')
            assert page.locator('#paneWorkspace').get_attribute('data-direction')=='vertical'
            page.reload()
            page.wait_for_function("window.__ready?.ready")
            assert page.locator('.chat-pane').count()==3
            assert page.locator('#paneWorkspace').get_attribute('data-direction')=='vertical'
            assert draft(page,0).input_value()=='left draft'
            assert draft(page,1).input_value()=='draft survives'
            assert draft(page,2).input_value()=='third draft'
            wait_pane(page,2,'Review mới')
            click_layout(pane(page,2), 'close-pane')
            assert page.locator('.chat-pane').count()==2
            assert page.locator('[data-session]').count()==4
            click_layout(pane(page,1), 'split-horizontal')
            page.set_viewport_size({'width':1000,'height':650})
            assert page.evaluate("document.querySelector('#workspace').scrollWidth <= document.querySelector('#workspace').clientWidth+2")
            assert not errors,errors
            print('PASS: independent sessions/panes, concurrent streams/cancel, 96-delta batch, fast completion, personal first-send, CLI enable refresh, 3-pane restore, persistent drafts, zero HTTP/JS errors.')
            browser.close()
    finally:
        server.shutdown()


if __name__ == '__main__':
    run()
