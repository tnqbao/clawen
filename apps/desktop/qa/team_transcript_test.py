"""Render an actual team-owned chat with a compact assignment and a Markdown table."""
import functools
import http.server
import json
import threading

from playwright.sync_api import expect, sync_playwright
from lead_chat_team_test import FIXTURE, TEAM_FIXTURE, PROJECT_FIXTURE, Handler, ROOT

PROMPT = (
    'Execute only this approved task in the selected project, read-only. '
    'Return the requested deliverable. Task and previous results (JSON data):\n'
    + json.dumps({
        'goal': 'Review the project',
        'deliverable': 'Findings table',
        'dependencyResults': [{'taskId': 'internal-id', 'result': 'NO_VISIBLE_RAW_RESULT <img id="prompt-injected">'}],
    })
)
TABLE = """Here are the results:

| Tiêu chí | Kết quả | Ghi chú |
| :--- | ---: | :---: |
| **Thời gian** | 30 | `a|b` |
| Literal \\| pipe | <img id="table-injected"> | OK |

```text
┌────┐
│ 1  │
└────┘
```

Ordinary prose a | b stays prose."""
MANAGED = """
(() => {
    if (window !== window.top) return;
    const api = window.go.main.Runtime;
    const list = api.ListSessions;
    api.ListSessions = async id => (await list(id)).map(session =>
        session.id==='minh-1' ? {...session, title:'Team task', teamManaged:true} : session);
})();
"""
CONVERSATION = FIXTURE.replace("'Historical question'", json.dumps(PROMPT)).replace(
    "'Historical answer'", json.dumps(TABLE)
) + TEAM_FIXTURE + PROJECT_FIXTURE + MANAGED


def run():
    server = http.server.HTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=ROOT / 'frontend'))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-gpu', '--renderer-process-limit=1'])
            page = browser.new_page(viewport={'width': 1200, 'height': 830})
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.add_init_script("localStorage.setItem('clawen.ui.language.v1','en');" + CONVERSATION)
            page.route('**/office/**', lambda route: route.fulfill(status=200, content_type='text/html', body=''))
            page.goto(f'http://127.0.0.1:{server.server_port}/')
            if page.locator('#onboardingDialog[open]').is_visible():
                page.locator('#onboardingSkip').click()
            transcript = page.locator('.pane-transcript:visible').first
            brief = transcript.locator('.team-input-brief')
            expect(brief).to_be_visible()
            expect(brief.locator('.team-input-title')).to_have_text('Assigned task')
            expect(brief).to_contain_text('Review the project')
            expect(brief).to_contain_text('Findings table')
            expect(brief.locator('.team-input-context')).to_have_text('1 prior task result provided')
            raw = brief.locator('.team-input-raw')
            expect(raw).not_to_be_visible()
            assert 'NO_VISIBLE_RAW_RESULT' not in transcript.inner_text()
            brief.locator('summary').click()
            expect(raw).to_be_visible()
            assert raw.text_content() == PROMPT
            brief.locator('summary').click()

            table = transcript.locator('.runtime-table-scroll table')
            expect(table.locator('th')).to_have_count(3)
            expect(table.locator('tbody tr')).to_have_count(2)
            expect(table.locator('tbody tr').first.locator('strong')).to_have_text('Thời gian')
            expect(table.locator('tbody tr').first.locator('code')).to_have_text('a|b')
            expect(table.locator('tbody tr').last.locator('td').first).to_have_text('Literal | pipe')
            assert table.locator('th').nth(1).evaluate('el=>getComputedStyle(el).textAlign') == 'right'
            assert table.locator('th').nth(2).evaluate('el=>getComputedStyle(el).textAlign') == 'center'
            expect(transcript.locator('.runtime-text-block .runtime-code-language')).to_have_text('Text')
            expect(transcript.locator('.runtime-text-block .runtime-code-copy')).to_have_text('Copy text')
            expect(transcript.locator('.runtime-text-block .hljs-attribute')).to_have_count(0)
            expect(page.locator('#prompt-injected,#table-injected')).to_have_count(0)
            assert 'Ordinary prose a | b stays prose.' in transcript.inner_text()

            for theme in ('light', 'dark', 'dracula'):
                page.evaluate('(theme)=>document.documentElement.dataset.theme=theme', theme)
                page.set_viewport_size({'width': 570, 'height': 800})
                assert transcript.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
                transcript.screenshot(path=f'/tmp/clawen-team-brief-{theme}.png')
            assert not errors, errors
            browser.close()
            print('PASS team brief, collapsed exact prompt, safe aligned tables, plain text, 3 themes and narrow pane')
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    run()

