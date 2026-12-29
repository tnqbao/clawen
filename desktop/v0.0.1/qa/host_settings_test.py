"""Exercise workspace host settings with synthetic Wails bindings, never SSH or WSL."""
import functools
import http.server
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from provider_settings_test import MOCK, QuietHandler

ROOT = Path(__file__).resolve().parents[1]
HOST_MOCK = """
window.__providerTestMode='existing';
(() => {
    if (window.parent !== window) return;
    let hosts = [{id:'local',name:'This computer',kind:'local',canTest:false,canExecute:true}];
    let serial = 0;
    const calls = {list:0,save:[],remove:[],discover:0,test:[]};
    window.hostCalls = calls;
    window.hostDiscovery = {supported:true,available:true,status:'available',distributions:['Ubuntu Fixture']};
    window.hostSaveFailure = false;
    window.hostListFailure = false;
    Object.assign(window.go.main.Runtime,{
        async ListWorkspaceHosts() { calls.list++; if (window.hostListFailure) throw new Error("Fixture list failed"); return structuredClone(hosts); },
        async SaveWorkspaceHost(profile) {
            calls.save.push(structuredClone(profile));
            if (window.hostSaveFailure) throw new Error('Fixture save failed');
            let host = {...profile,id:profile.id || String(++serial),canTest:true,canExecute:false};
            hosts = [...hosts.filter(old=>old.id!==host.id),host];
            return host;
        },
        async DiscoverWorkspaceWSL() { calls.discover++; return structuredClone(window.hostDiscovery); },
        async TestWorkspaceHost(id) { calls.test.push(id); return {reachable:true,canExecute:false,status:'path_reachable'}; },
        async DeleteWorkspaceHost(id) { calls.remove.push(id); hosts=hosts.filter(host=>host.id!==id); }
    });
})();
"""


def run():
    server = http.server.HTTPServer(('127.0.0.1', 0), functools.partial(QuietHandler, directory=ROOT / 'frontend'))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-gpu', '--renderer-process-limit=1'])
            for width, height in [(1440, 850), (390, 844)]:
                page = browser.new_page(viewport={'width': width, 'height': height})
                page.add_init_script("try{localStorage.setItem('clawen.ui.language.v1','en')}catch{}")
                page.add_init_script(MOCK + HOST_MOCK)
                page.route('**/office/**', lambda route: route.fulfill(status=200, content_type='text/html', body=''))
                errors=[]
                page.on('pageerror', lambda err: errors.append(str(err)))
                page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')
                page.wait_for_function('providerTest.calls.ready > 0')
                page.locator('#settingsBottom').click()
                settings=page.locator('#providerSettingsPage')
                settings.locator('[data-section=hosts]').click()
                expect(settings).to_contain_text('Execution available')
                list_count = page.evaluate('hostCalls.list')
                page.evaluate('window.hostListFailure=true')
                assert page.evaluate('hostCalls.test.length === 0 && hostCalls.discover === 0')
                settings.get_by_role('button',name='+ Add host',exact=True).click()
                settings.get_by_label('Display name').fill('Preserved draft')
                settings.get_by_label('Absolute project directory').fill('/home/test/draft')
                settings.get_by_label('Distribution').fill('Old distro')
                settings.get_by_label('Connection type').select_option('ssh')
                expect(settings.get_by_label('Display name')).to_have_value('Preserved draft')
                expect(settings.get_by_label('Absolute project directory')).to_have_value('/home/test/draft')
                expect(settings.get_by_label('Port',exact=True)).to_have_value('22')
                settings.get_by_label('Host (DNS name or IPv4)').fill('unused.example')
                settings.get_by_label('Connection type').select_option('wsl')
                expect(settings.get_by_label('Distribution')).to_have_value('')
                expect(settings.get_by_label('Display name')).to_have_value('Preserved draft')
                page.evaluate("window.hostDiscovery={supported:false,available:false,status:'unsupported',distributions:[]}")
                settings.get_by_role('button',name='Find installed WSL distributions').click()
                expect(settings).to_contain_text('WSL discovery is only available on Windows.')
                page.evaluate("window.hostDiscovery={supported:true,available:true,status:'available',distributions:[]}")
                settings.get_by_role('button',name='Find installed WSL distributions').click()
                expect(settings).to_contain_text('No distributions found.')
                page.evaluate("window.hostDiscovery={supported:true,available:false,status:'missing',distributions:[]}")
                settings.get_by_role('button',name='Find installed WSL distributions').click()
                expect(settings.locator('.setup-error')).to_contain_text('WSL is unavailable')
                page.evaluate("window.hostDiscovery={supported:true,available:true,status:'available',distributions:['Ubuntu Fixture']}")
                settings.get_by_label('Display name').fill('Fixture WSL')
                settings.get_by_role('button',name='Find installed WSL distributions').click()
                settings.get_by_role('button',name='Ubuntu Fixture',exact=True).click()
                settings.get_by_label('Absolute project directory').fill('/home/test/project')
                page.evaluate('window.hostSaveFailure=true')
                settings.get_by_role('button',name='Save profile').click()
                expect(settings.locator('.setup-error')).to_contain_text('Fixture save failed')
                expect(settings.get_by_label('Distribution')).to_have_value('Ubuntu Fixture')
                expect(settings.get_by_label('Display name')).to_have_value('Fixture WSL')
                page.evaluate('window.hostSaveFailure=false')
                settings.get_by_role('button',name='Save profile').click()
                expect(settings).to_contain_text('Fixture WSL')
                expect(settings).to_contain_text('Profile saved. No connection was made.')
                assert page.evaluate('hostCalls.list') == list_count
                expect(settings).to_contain_text('Saved profile · remote execution unavailable')
                assert page.evaluate('hostCalls.test.length === 0 && hostCalls.discover === 4')
                assert page.evaluate("hostCalls.save.every(p=>p.kind!=='wsl' || !p.host && !p.user && !p.port)")
                row=settings.locator('.host-row').filter(has_text='Fixture WSL')
                row.get_by_role('button',name='Test path',exact=True).click()
                expect(row).to_contain_text('Directory reachable · remote execution unavailable')
                assert page.evaluate('hostCalls.test.length') == 1
                settings.get_by_role('button',name='+ Add host',exact=True).click()
                settings.get_by_label('Connection type').select_option('ssh')
                settings.get_by_label('Display name').fill('Fixture SSH')
                settings.get_by_label('Host (DNS name or IPv4)').fill('fixture.example')
                settings.get_by_label('SSH user (optional)').fill('test')
                settings.get_by_label('Port',exact=True).fill('2222')
                settings.get_by_label('Absolute project directory').fill('/srv/test/project')
                settings.get_by_role('button',name='Save profile').click()
                row=settings.locator('.host-row').filter(has_text='Fixture SSH')
                expect(row).to_contain_text('test@fixture.example:2222')
                row.get_by_role('button',name='Edit',exact=True).click()
                settings.get_by_label('Display name').fill('Renamed SSH')
                settings.get_by_role('button',name='Save profile').click()
                row=settings.locator('.host-row').filter(has_text='Renamed SSH')
                expect(row).to_contain_text('/srv/test/project')
                assert page.evaluate('hostCalls.test.length') == 1
                assert settings.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
                page.screenshot(path=f'/tmp/clawen-host-settings-{width}.png')
                row.get_by_role('button',name='Remove',exact=True).click()
                row.get_by_role('button',name='Confirm remove',exact=True).click()
                expect(row).to_have_count(0)
                expect(settings).to_contain_text('Profile removed.')
                assert page.evaluate('hostCalls.list') == list_count
                assert page.evaluate('hostCalls.remove.length') == 1
                assert page.evaluate('providerTest.calls.send') == 0
                assert not errors, errors
                print(f'PASS host settings {width}: local default; WSL discovery; explicit probe; SSH add/edit/remove; no auto-connect, no provider call',flush=True)
                page.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    run()
