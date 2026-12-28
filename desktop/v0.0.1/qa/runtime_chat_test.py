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
        sessions: [session('minh-1','black','Lịch sử Minh'), session('cam-1','orange','Lịch sử Cam')],
        messages: {
            'minh-1':[message('minh-1','old','user','Historical question',1),
                      message('minh-1','old','assistant','Historical answer',2)],
            'cam-1':[]
        },
        count: 2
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
    window.runtime = {EventsOn: (name,cb) => {
        if (name === 'clawen:run-event') listeners.push(cb);
        return () => {};
    }};
    window.go = {main:{Runtime:{
        ListProviders: async () => [
            {id:'codex',name:'Codex',installed:true},
            {id:'claude',name:'Claude Code',installed:false}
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
            if (input.workingDir !== '/fixture/workspace' || input.provider !== 'codex')
                throw new Error('Workspace/provider mismatch');
            const item = session('session-'+(++data.count),input.agentId,input.title || 'Hội thoại mới');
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
                    delta(item,turn,'late');
                }, 220);
                setTimeout(() => {
                    if (running.has(id)) finish(item,turn,'completed');
                }, 900);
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


def wait_mode(page, agent, mode):
    page.wait_for_function(
        "([id,mode]) => document.querySelector('#officeFrame').contentWindow.clawenDemo"
        ".getState().find(a=>a.id===id).mode === mode",
        arg=[agent, mode],
    )


def wait_content(page, text):
    page.wait_for_function(
        "text => document.querySelector('#transcript').textContent.includes(text)",
        arg=text,
    )


def new_session(page):
    page.locator('#newChat').click()
    page.locator('#runtimeProvider option[value="claude"]').wait_for(state="attached")
    assert page.locator('#runtimeProvider option[value="claude"]').is_disabled()
    page.locator('#runtimeProvider').select_option('codex')
    assert page.locator('#runtimeCreate').is_disabled()
    page.locator('#runtimePick').click()
    page.locator('#runtimeTitle').fill('Phiên Minh thứ hai')
    page.locator('#runtimeCreate').click()
    page.locator('#settingsDialog').wait_for(state='hidden')
    page.wait_for_function("document.querySelector('#runtimeSession').options.length === 3")


def run():
    server = http.server.ThreadingHTTPServer(
        ('127.0.0.1', 0), functools.partial(Handler, directory=ROOT / 'frontend')
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    errors = []

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox'])
            page = browser.new_page(viewport={'width': 1440, 'height': 850})
            page.add_init_script(FIXTURE)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('response', lambda response: errors.append(str(response.status) + ' ' + response.url)
                    if response.status >= 400 else None)
            page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')
            wait_content(page, 'Historical answer')
            assert 'v0.0.2' in page.title()
            assert 'Phase 2' not in page.locator('#transcript').inner_text()
            page.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo?.stats().assetsReady")
            wait_mode(page, 'black', 'seatedIdle')
            assert set(office_modes(page).values()) == {'seatedIdle'}

            # History and draft are session-scoped, not tied to a single fabricated transcript.
            page.locator('#draft').fill('draft minh')
            page.locator('[data-agent=orange]').click()
            page.locator('#draft').fill('draft cam')
            page.locator('[data-agent=black]').click()
            assert page.locator('#draft').input_value() == 'draft minh'
            new_session(page)
            assert page.locator('#runtimeSession').locator('option').count() == 3
            assert not page.locator('#draft').input_value()
            page.locator('#draft').fill('normal')
            page.locator('#sendButton').click()
            wait_mode(page, 'black', 'typing')
            assert office_modes(page)['orange'] == 'seatedIdle'
            wait_content(page, 'Early ')
            page.locator('[data-agent=orange]').click()
            assert page.locator('#draft').input_value() == 'draft cam'
            page.locator('[data-agent=black]').click()
            wait_content(page, 'Early late')
            assert 'Early Early' not in page.locator('#transcript').inner_text()
            wait_mode(page, 'black', 'seatedIdle')
            assert page.locator('#runtimeCancel').is_hidden()

            # Fast completion before the Send RPC returns must never resurrect a "running" turn.
            page.locator('#draft').fill('fast')
            page.locator('#sendButton').click()
            wait_content(page, '<img id="injected"> complete')
            assert page.locator('#injected').count() == 0
            page.wait_for_function("document.querySelector('#chatStatus').textContent === 'Hoàn thành'")
            wait_mode(page, 'black', 'seatedIdle')

            page.locator('#draft').fill('cancel me')
            page.locator('#sendButton').click()
            page.locator('#runtimeCancel').click()
            page.wait_for_function("document.querySelector('#chatStatus').textContent === 'Đã hủy'")
            wait_mode(page, 'black', 'seatedIdle')

            # Choosing a cat via the renderer still selects chat without moving the cat.
            page.evaluate("document.querySelector('#officeFrame').contentWindow.clawenDemo.select('cat6')")
            page.wait_for_function("document.querySelector('#chatName').textContent.includes('Trắng')")
            assert page.locator('#draft').is_disabled()
            assert page.locator('#sendButton').is_disabled()

            page.locator('[data-agent=black]').click()
            page.locator('#runtimeSession').select_option('minh-1')
            wait_content(page, 'Historical answer')
            assert page.locator('#draft').input_value() == 'draft minh'
            page.reload()
            page.wait_for_function("document.querySelector('#runtimeSession').options.length === 3")
            page.locator('#runtimeSession').select_option('minh-1')
            wait_content(page, 'Historical answer')

            # Panel reorder/hide still preserves an actively selected conversation.
            page.locator('#layoutButton').click()
            page.locator('[data-move=office][data-delta="1"]').click()
            page.locator('[data-show=office]').uncheck()
            page.locator('[data-show=office]').check()
            assert page.locator('#runtimeSession').input_value() == 'minh-1'
            page.locator('#layoutButton').click()
            page.set_viewport_size({'width':1000,'height':650})
            assert page.evaluate("document.querySelector('#workspace').scrollWidth <= document.querySelector('#workspace').clientWidth + 2")
            page.screenshot(path=str(ROOT/'qa/runtime-chat.png'))
            assert not errors, errors
            print('PASS: actual frontend contract, history, stream races, cancel, six agent states, provider/workspace, escaping, reload, drafts and layout.')
            browser.close()
    finally:
        server.shutdown()


if __name__ == '__main__':
    run()
