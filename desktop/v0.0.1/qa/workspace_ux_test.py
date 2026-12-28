"""Private browser screenshots of the real desktop shell with injected test fixtures."""

from pathlib import Path
import functools
import hashlib
import http.server
import threading
from playwright.sync_api import sync_playwright
from runtime_chat_test import FIXTURE, Handler, wait_mode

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
    page.wait_for_function("document.querySelector('#officeFrame').contentWindow.clawenDemo?.stats().assetsReady")
    wait_mode(page, 'black', 'seatedIdle')
    page.evaluate("""
        () => {
            const badge=document.createElement('div');
            badge.textContent='QA FIXTURE · DỮ LIỆU MINH HỌA';
            badge.style.cssText='position:fixed;top:49px;right:8px;z-index:200;padding:4px 7px;font:10px sans-serif;background:#f2dca6;color:#5b4926;border-radius:4px;pointer-events:none';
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


def run():
    server = http.server.ThreadingHTTPServer(
        ('127.0.0.1', 0), functools.partial(Handler, directory=ROOT / 'frontend')
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    errors = []

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox'])
            for name, seed in [('empty', EMPTY), ('unavailable', EMPTY), ('populated', POPULATED)]:
                page = browser.new_page(viewport={'width': 1440, 'height': 850})
                fixture = FIXTURE.replace("{id:'codex',name:'Codex',installed:true}", "{id:'codex',name:'Codex',installed:false}") if name == 'unavailable' else FIXTURE
                page.add_init_script("if(window === window.top) {" + seed + "}\n" + fixture)
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')
                ready(page)
                if name in ('empty', 'unavailable'):
                    page.wait_for_selector('.runtime-welcome')
                    assert page.locator('[data-session]').count() == 0
                    assert page.locator('#draft').is_enabled()
                    assert page.locator('#sendButton').is_disabled()
                    if name == 'unavailable':
                        page.locator('[data-agent=cat4]').click()
                        page.locator('#runtimeAvailability').wait_for()
                        assert page.locator('#runtimeAvailabilityTitle').inner_text() == 'Chưa cài CLI'
                        assert 'đăng nhập' in page.locator('#runtimeAvailabilityHint').inner_text()
                        page.locator('#runtimeProviderChoice').click()
                        assert page.locator('[data-pick-provider=codex]').is_disabled()
                        assert page.locator('[data-pick-provider=claude]').is_disabled()
                        page.locator('#runtimeProviderChoice').click()
                        page.locator('#runtimePick').click()
                        page.wait_for_function("document.querySelector('#runtimePickedPath').textContent==='workspace'")
                        page.locator('#draft').fill('Dữ liệu thử, không gọi provider')
                        assert page.locator('#sendButton').is_disabled()
                        page.locator('#runtimeProviderRefresh').click()
                        assert page.locator('#runtimeAvailability').is_visible()
                        assert page.evaluate('window.__testCounters.sends') == 0
                        page.locator('#draft').fill('')
                else:
                    page.wait_for_selector('.runtime-code-block')
                    assert page.locator('.workspace-group').count() == 2
                    assert page.locator('[data-session]').count() == 5
                    assert page.locator('.runtime-code-block pre').count() == 1
                    assert page.locator('.runtime-content ul li').count() == 3
                assert page.evaluate("document.querySelector('#panel-chat').getBoundingClientRect().width > document.querySelector('#panel-office').getBoundingClientRect().width")
                screenshot(page, f'workspace-ux-{name}-1440.png', (1440, 850))
                screenshot(page, f'workspace-ux-{name}-1000.png', (1000, 650))
                if name == 'populated':
                    page.locator('#themeButton').click()
                    screenshot(page, 'workspace-ux-populated-dark.png', (1440, 850))
                page.close()
            browser.close()
            assert not errors, errors
            print('PASS: empty/unavailable/populated native shell fixture, session grouping, Markdown, chat-first sizing, dark theme and responsive widths.')
    finally:
        server.shutdown()


if __name__ == '__main__':
    run()
