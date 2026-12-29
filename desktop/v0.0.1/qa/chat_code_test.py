"""Real transcript renderer: code colors, clipboard, streaming and inert provider output."""

import functools
import http.server
import json
import threading

from playwright.sync_api import expect, sync_playwright

from runtime_chat_test import FIXTURE, Handler, ROOT, draft, pane, wait_pane_status


SAMPLES = {
    'typescript': 'const label: string = "<img id=\\\"code-injected\\\">";\n// Readable comment\nlet count = 42;',
    'go': 'package main\nfunc main() { println("hello") }',
    'python': 'def greet(name):\n    return f"Hello {name}"',
    'powershell': 'Get-ChildItem | Where-Object { $_.Name -eq "demo" }',
    'dockerfile': 'FROM alpine:3.20\nRUN echo "hello"',
    'diff': '-old\n+new',
    'xml': '<img id="xml-injected" src=x onerror="alert(1)">',
    'unknown-language': '<img id="unknown-injected">\n& literal',
}
HISTORY = 'Review `example.go` and raw <img id="prose-injected">.\n\n' + '\n\n'.join(
    '```' + language + '\n' + value + '\n```'
    for language, value in SAMPLES.items()
)
HISTORY += '\n\n~~~~c#\nstring label = "hello";\n~~~~'
HISTORY += '\n\n```\n  plain text & < >\n```'
STREAM_PREFIX = '```javascript\nconst status = "loading";'
STREAM_SUFFIX = '\nlet answer = 42;\n```\n\nFinished.'
CODE_STREAM = """
            if (prompt === 'code-stream') {
                delta(item,turn,%s);
                window.__finishCodeStream = () => {
                    if (!running.has(id)) return;
                    delta(item,turn,%s);
                    finish(item,turn,'completed');
                };
            } else delta(item,turn,'Early ');
""" % (json.dumps(STREAM_PREFIX), json.dumps(STREAM_SUFFIX))
CODE_FIXTURE = (
    FIXTURE.replace("'Historical answer'", json.dumps(HISTORY))
    .replace("delta(item,turn,'Early ');", CODE_STREAM)
    .replace("prompt !== 'fast' && prompt !== 'cancel me'", "prompt !== 'fast' && prompt !== 'cancel me' && prompt !== 'code-stream'")
)


def check_palette(page):
    colors = {}
    for theme in ['light', 'dark', 'dracula']:
        page.evaluate('(theme) => document.documentElement.dataset.theme = theme', theme)
        palette = page.evaluate("""() => {
            const code = document.querySelector('.runtime-code-block code');
            return Object.fromEntries(['keyword','string','comment','number'].map(token => [
                token, getComputedStyle(code.querySelector('.hljs-'+token)).color
            ]));
        }""")
        assert len(set(palette.values())) == 4, (theme, palette)
        colors[theme] = palette
    assert len(set(color['keyword'] for color in colors.values())) == 3, colors
    return colors


def run():
    server = http.server.HTTPServer(
        ('127.0.0.1', 0), functools.partial(Handler, directory=ROOT / 'frontend')
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    errors = []

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--renderer-process-limit=1', '--disable-gpu'])
            context = browser.new_context(viewport={'width': 1280, 'height': 810}, permissions=['clipboard-read', 'clipboard-write'])
            page = context.new_page()
            page.add_init_script(CODE_FIXTURE)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('response', lambda response: errors.append(str(response.status)+' '+response.url) if response.status >= 400 else None)
            page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')

            transcript = pane(page, 0).locator('.pane-transcript')
            transcript.locator('.runtime-code-block').first.wait_for()
            blocks = transcript.locator('.runtime-code-block')
            assert blocks.count() == len(SAMPLES) + 2
            for i, (language, source) in enumerate(SAMPLES.items()):
                block = blocks.nth(i)
                code = block.locator('pre code')
                assert block.locator('.runtime-code-language').inner_text() == language
                assert code.text_content() == source, (language, code.text_content(), source)
                count = code.locator('span[class]').count()
                assert (count > 0) == (language != 'unknown-language'), (language, count)
            assert blocks.nth(len(SAMPLES)).locator('.hljs-keyword,.hljs-built_in').count() > 0
            assert blocks.last.locator('code').text_content() == '  plain text & < >'
            assert transcript.locator('p code').inner_text() == 'example.go'
            assert page.locator('#code-injected,#xml-injected,#unknown-injected,#prose-injected').count() == 0

            colors = check_palette(page)
            blocks.first.locator('button.runtime-code-copy').click()
            expect(blocks.first.locator('button.runtime-code-copy')).to_have_text('Copied')
            assert page.evaluate('navigator.clipboard.readText()').replace('\r\n', '\n') == SAMPLES['typescript']

            # A split/narrow viewport must contain horizontal code scrolling.
            page.set_viewport_size({'width': 620, 'height': 700})
            assert page.evaluate("document.querySelector('#workspace').scrollWidth <= document.querySelector('#workspace').clientWidth+2")
            page.set_viewport_size({'width': 1280, 'height': 810})

            # Live partial fenced output highlights before the closing fence arrives;
            # the same response then finishes without HTML injection or duplication.
            draft(page, 0).fill('code-stream')
            pane(page, 0).locator('[data-action=send]').click()
            partial = transcript.locator('.runtime-code-block').last
            page.wait_for_function("""text => [...document.querySelectorAll('.runtime-code-block pre code')]
                .some(node => node.textContent === text && node.querySelector('.hljs-keyword'))""", arg=STREAM_PREFIX.split('\n', 1)[1], timeout=30000)
            expect(partial.locator('.hljs-string')).to_have_count(1)
            page.evaluate('window.__finishCodeStream()')
            wait_pane_status(page, 0, 'Completed')
            expect(partial.locator('pre code')).to_have_text('const status = "loading";\nlet answer = 42;', use_inner_text=False)
            assert partial.locator('.hljs-number').count() == 1
            assert 'Finished.' in transcript.inner_text()

            # Excessive or absent grammars fail closed to exact, uncolored text.
            fallback = page.evaluate("""async () => {
                const {renderMarkdown} = await import('./runtime-markdown.js');
                const target = document.createElement('div');
                const source = 'a'.repeat(50001) + '<img id="oversized-injected">';
                renderMarkdown(target, '~~~javascript\\n'+source+'\\n~~~');
                const code = target.querySelector('pre code');
                return {same: code.textContent === source, spans: code.querySelectorAll('span').length,
                    injected: !!target.querySelector('img')};
            }""")
            assert fallback == {'same': True, 'spans': 0, 'injected': False}, fallback
            assert not errors, errors
            print('PASS: 7 languages + C#, unknown/plain fallback, actual light/dark/dracula colors', colors)
            print('PASS: accurate clipboard, narrow layout, live partial/complete fenced code, raw HTML inert, 50k limit')
            browser.close()
    finally:
        server.shutdown()


if __name__ == '__main__':
    run()
