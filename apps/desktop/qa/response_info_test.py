"""Compact per-response actions and explicit token detail disclosure."""
import functools
import http.server
import threading

from playwright.sync_api import expect, sync_playwright
from composer_actions_test import ComposerHandler
from runtime_chat_test import ROOT

FIXTURE = """
async () => {
    const {renderMessages} = await import('/runtime-chat-view.js');
    const transcript = document.createElement('article');
    transcript.className = 'pane-transcript';
    document.querySelector('#fixture').append(transcript);
    const agent = {id:'black', avatar:'black', name:'Coordinator'};
    const common = {sessionId:'qa-chat', turnId:'qa-turn', error:'', status:'completed',
        createdAt:'2026-12-29T12:00:00Z', updatedAt:'2026-12-29T12:00:08Z'};
    const messages = [
        {...common,id:'qa-user',role:'user',content:'A question',sequence:1},
        {...common,id:'qa-response',role:'assistant',content:'An answer',sequence:2,model:'fixture-model',effort:'high',
            tokenUsage:{inputIncludesCache:true,inputTokens:120,outputTokens:5,cacheReadInputTokens:40}},
    ];
    window.renderResponseFixture = () => {
        renderMessages(transcript,messages,agent,false,'',false);
        transcript.querySelector('[data-role=assistant] [data-action=branch-message]').hidden = false;
    };
    window.renderResponseFixture();
}
"""

def run():
    server = http.server.HTTPServer(('127.0.0.1',0), functools.partial(ComposerHandler, directory=ROOT/'frontend'))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,args=['--no-sandbox','--disable-gpu','--renderer-process-limit=1'])
            context=browser.new_context(permissions=['clipboard-read','clipboard-write'],viewport={'width':390,'height':650})
            page=context.new_page()
            page.goto(f'http://127.0.0.1:{server.server_port}/__composer_fixture__')
            page.evaluate(FIXTURE)
            answer=page.locator('[data-message-id=qa-response]')
            info=answer.get_by_role('button',name='Response info')
            copy=answer.get_by_role('button',name='Copy response')
            panel=answer.locator('.response-info-panel')
            expect(panel).to_be_hidden()
            expect(info).to_have_attribute('aria-expanded','false')
            assert copy.inner_text()==''
            assert page.locator('[data-message-id=qa-user]').get_attribute('title') is None
            expect(answer.locator('.runtime-run-progress')).to_contain_text('Worked for 8s')
            row=answer.locator('.response-actions').bounding_box()
            assert row['height'] <= 26, row
            for theme in ('light','dark','dracula'):
                page.evaluate('theme=>document.documentElement.dataset.theme=theme',theme)
                info.click()
                expect(info).to_have_attribute('aria-expanded','true')
                expect(panel).to_contain_text('Token usage')
                expect(panel).to_contain_text('Input (includes cache) 120')
                expect(panel).to_contain_text('Cache read 40')
                expect(panel).to_contain_text('fixture-model')
                page.evaluate('window.renderResponseFixture()')
                expect(panel).to_be_visible()
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                info.focus(); info.press('Escape')
                expect(panel).to_be_hidden()
            copy.click()
            expect(answer.get_by_role('button',name='Copied')).to_be_visible()
            assert page.evaluate('navigator.clipboard.readText()')=='An answer'
            print('PASS compact icon-only copy/branch/info, actual token disclosure, theme/narrow layout, Esc and rerender')
            browser.close()
    finally:
        server.shutdown()

if __name__=='__main__':
    run()
