"""Private browser screenshots of the real desktop shell with injected test fixtures."""

from pathlib import Path
import functools
import hashlib
import http.server
import threading
from playwright.sync_api import expect, sync_playwright
from runtime_chat_test import FIXTURE, Handler, click_layout, wait_presence

ROOT = Path(__file__).resolve().parent.parent
EMPTY = "localStorage.setItem('clawen-test-store', JSON.stringify({sessions:[],messages:{},count:0}));"

POPULATED = r"""
(() => {
    const now = new Date();
    const before = minutes => new Date(now.valueOf() - minutes * 60000).toISOString();
    const session = (id, agentId, title, workingDir, status, minutes) => ({
        id, agentId, title, workingDir, provider:'codex', providerSessionId:'',
        status, createdAt:before(minutes+1),updatedAt:before(minutes)
    });
    const msg = (id, role, content, sequence, status='completed') => ({
        id:'msg-'+id,sessionId:'qa-review',turnId:'qa-turn',role,content,sequence,error:'',
        status,createdAt:before(4),updatedAt:before(3)
    });
    const sessions = [
        session('qa-review','cat4','Kiểm tra luồng đăng nhập','D:\\Workspace\\Viko-ERP','completed',3),
        session('qa-bug','black','Phân tích lỗi báo cáo','D:\\Workspace\\Viko-ERP','idle',9),
        session('qa-api','orange','Rà soát API dashboard','D:\\Workspace\\Viko-ERP','idle',25),
        session('qa-shell','calico','Tinh chỉnh bố cục workspace','D:\\Workspace\\Clawen','completed',42),
        session('qa-deploy','cat6','Kiểm tra lệnh build','D:\\Workspace\\Clawen','idle',60),
    ];
    const response = [
        'Mình đã rà soát luồng đăng nhập và xác định được điểm cần chú ý.',
        '',
        '### Kết quả kiểm tra',
        '- **Xác thực:** tách phần kiểm tra thông tin đăng nhập khỏi giao diện.',
        '- **Lỗi:** trả thông báo rõ ràng khi phiên hết hạn.',
        '- **Điều hướng:** giữ lại trang đích sau khi đăng nhập thành công.',
        '',
        'Ví dụ xử lý trạng thái phiên trong `auth.ts`:',
        '',
        '```ts',
        'if (!session) {',
        '    return { status: "unauthorized" };',
        '}',
        '',
        'return { status: "ready", user: session.user };',
        '```',
        '',
        'Bước tiếp theo là chạy các test đăng nhập và xác nhận luồng chuyển trang.',
    ].join('\n');
    localStorage.setItem('clawen-test-store', JSON.stringify({
        sessions,
        messages:{
            'qa-review':[msg('user','user','Rà soát luồng đăng nhập và đề xuất cách xử lý khi session hết hạn.',1),
                         msg('assistant','assistant',response,2)],
            'qa-bug':[], 'qa-api':[], 'qa-shell':[], 'qa-deploy':[]
        },
        count: 5
    }));
})();
"""


def ready(page):
    page.wait_for_function("document.body.classList.contains('runtime-live')")
    page.wait_for_function("document.querySelectorAll('.chat-pane').length > 0")
    page.wait_for_function("window.__runtimeReady?.ready === true")
    if page.locator("#onboardingDialog[open]").is_visible(): page.locator("#onboardingSkip").click()
    page.evaluate("""
        () => {
            const badge=document.createElement('div');
            badge.textContent='QA FIXTURE · DỮ LIỆU MINH HỌA';
            badge.style.cssText='position:fixed;top:5px;right:9px;z-index:200;padding:4px 7px;font:10px sans-serif;background:#e1c792;color:#594624;border-radius:4px;pointer-events:none';
            document.body.append(badge);
        }
    """)


def screenshot(page, name, size):
    page.set_viewport_size({'width': size[0], 'height': size[1]})
    page.wait_for_timeout(200)
    assert page.evaluate("document.querySelector('#workspace').scrollWidth <= document.querySelector('#workspace').clientWidth + 2")
    path = ROOT / 'qa' / name
    page.screenshot(path=str(path))
    print(f'{path} {path.stat().st_size} {hashlib.sha256(path.read_bytes()).hexdigest()}', flush=True)


SECOND = r"""
(() => {
    const data=JSON.parse(localStorage.getItem('clawen-test-store'));
    const now=new Date().toISOString();
    const entry=(id,role,content,sequence)=>({
        id,sessionId:'qa-api',turnId:'qa-api-turn',role,content,sequence,error:'',status:'completed',
        createdAt:now,updatedAt:now
    });
    data.messages['qa-api'] = [
        entry('qa-api-user','user','Kiểm tra cách dashboard gọi API và xử lý phản hồi lỗi.',1),
        entry('qa-api-agent','assistant',
            '### Luồng dữ liệu dashboard\n- Tách API client khỏi component.\n- Xử lý trạng thái đang tải và lỗi riêng.\n\n**Đề xuất:** dùng một hàm tải dữ liệu cho mỗi endpoint.\n\n```ts\nconst result = await api.getDashboard();\nreturn result.items;\n```\n\nCó thể bổ sung test phản hồi lỗi trước khi thay đổi giao diện.',2)
    ];
    data.messages['qa-bug'] = [
        {...entry('qa-bug-user','user','Kiểm tra lỗi hiển thị báo cáo khi dữ liệu rỗng.',1),sessionId:'qa-bug',turnId:'qa-bug-turn'},
        {...entry('qa-bug-agent','assistant','### Phân tích báo cáo\n- Kiểm tra dữ liệu rỗng trước khi render.\n- Giữ thông báo lỗi tách biệt.\n\nĐề xuất thêm test với danh sách rỗng.',2),sessionId:'qa-bug',turnId:'qa-bug-turn'}
    ];
    localStorage.setItem('clawen-test-store',JSON.stringify(data));
})();
"""

LIFECYCLE = """
window.addEventListener('clawen:runtime-ready', event => {window.__runtimeReady=event.detail;});
window.addEventListener('clawen:open-settings', event => {window.__settingsOpen=event.detail || {};});
"""


def run():
    server = http.server.ThreadingHTTPServer(
        ('127.0.0.1', 0), functools.partial(Handler, directory=ROOT / 'frontend')
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    errors = []

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox'])
            page = browser.new_page(viewport={'width':1440,'height':850})
            page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
            unavailable = FIXTURE.replace("{id:'codex',name:'Codex',installed:true", "{id:'codex',name:'Codex',installed:false")
            page.add_init_script("if(window === window.top) {" + EMPTY + LIFECYCLE + "}\n" + unavailable)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(f'http://127.0.0.1:{server.server_port}/',wait_until='domcontentloaded')
            ready(page)
            assert page.locator('#panel-office').is_hidden()
            assert page.locator('.pane-availability').is_visible()
            assert page.locator('.availability-copy strong').inner_text() == 'Chưa cài CLI'
            assert page.locator('[data-part=draft]').is_enabled()
            assert page.locator('[data-action=send]').is_disabled()
            assert page.locator('[data-session]').count() == 0
            provider = page.locator('[data-part=provider-choice]')
            menu = page.locator('.pane-menu').filter(has=provider)
            arrow = provider.locator('.control-chevron')
            expect(arrow).to_be_visible()
            expect(arrow).to_have_css("transform", "none")
            provider.focus()
            page.keyboard.press('Enter')
            assert menu.evaluate("el => el.open")
            expect(arrow).to_have_css("transform", "matrix(-1, 0, 0, -1, 0, 0)")
            assert page.locator('[data-action=pick-provider][data-value=codex]').is_disabled()
            assert page.locator('[data-action=pick-provider][data-value=claude]').is_disabled()
            page.keyboard.press('Enter')
            assert not menu.evaluate("el => el.open")
            expect(arrow).to_have_css("transform", "none")
            page.locator('[data-action=provider-settings]').click()
            assert page.evaluate("window.__settingsOpen.section") == 'providers'
            assert page.locator('#providerSettingsPage').is_visible()
            page.keyboard.press('Escape')
            page.locator('#settingsBottom').click()
            assert page.evaluate("Object.keys(window.__settingsOpen).length") == 0
            assert page.locator('#providerSettingsPage').is_visible()
            page.keyboard.press('Escape')
            screenshot(page,'pane-empty-unavailable-1440.png',(1440,850))
            screenshot(page,'pane-empty-unavailable-1000.png',(1000,650))
            page.close()

            page = browser.new_page(viewport={'width':1440,'height':850})

            page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','vi')}catch{}")
            page.add_init_script("if(window === window.top) {" + POPULATED + SECOND + LIFECYCLE + "}\n" + FIXTURE)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(f'http://127.0.0.1:{server.server_port}/',wait_until='domcontentloaded')
            ready(page)
            page.wait_for_selector('.runtime-code-block')
            assert page.locator('.agent-group').count() == 6
            assert page.locator('[data-session]').count() == 5
            screenshot(page,'pane-populated-1440.png',(1440,850))
            click_layout(page, 'split-horizontal')
            page.locator('[data-agent-toggle=orange]').click()
            page.locator('[data-session=qa-api]').click()
            page.wait_for_function("document.querySelectorAll('.chat-pane').length === 2 && document.querySelectorAll('.runtime-code-block').length === 2")
            assert page.locator('.chat-pane').nth(0).locator('.pane-transcript').inner_text().find('luồng đăng nhập') >= 0
            assert 'dashboard' in page.locator('.chat-pane').nth(1).locator('.pane-transcript').inner_text()
            assert page.locator('.chat-pane').nth(0).bounding_box()['x'] < page.locator('.chat-pane').nth(1).bounding_box()['x']
            assert not page.locator('body').evaluate("node => node.classList.contains('dark')")
            page.locator('#themeButton').click()
            screenshot(page,'pane-split-dark-1440.png',(1440,850))
            screenshot(page,'pane-split-dark-1000.png',(1000,650))
            page.set_viewport_size({'width':1440,'height':850})
            click_layout(page.locator('.chat-pane').nth(1), 'add-pane')
            page.locator('[data-agent-toggle=black]').click()
            page.locator('[data-session=qa-bug]').click()
            page.wait_for_function("document.querySelectorAll('.chat-pane').length===3 && document.querySelectorAll('.pane-transcript')[2].textContent.includes('Phân tích báo cáo')")
            screenshot(page,'pane-three-dark-1440.png',(1440,850))
            screenshot(page,'pane-three-dark-1000.png',(1000,650))
            click_layout(page.locator('.chat-pane').nth(2), 'close-pane')
            page.locator('#themeButton').click()
            screenshot(page,'pane-split-light-1440.png',(1440,850))
            page.locator('#railOffice').click()
            page.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo?.stats().assetsReady")
            wait_presence(page,'black','absent')
            assert page.locator('#panel-office').is_visible()
            screenshot(page,'pane-office-1440.png',(1440,850))
            page.close()
            browser.close()
            assert not errors,errors
            print('PASS: native light default, no CLI, actual agent sessions, split chat, light/compact, optional office, Settings event.')
    finally:
        server.shutdown()


if __name__ == '__main__':
    run()
