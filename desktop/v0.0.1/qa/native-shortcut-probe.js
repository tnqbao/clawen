(() => {
    'use strict';

    const report = value => window.runtime.LogInfo('CLAWEN_NATIVE_QA ' + value);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const assert = (ok, message) => { if (!ok) throw new Error(message); };
    const until = async (test, name, timeout = 15000) => {
        for (let elapsed = 0; elapsed < timeout; elapsed += 50) {
            const result = await test();
            if (result) return result;

            await pause(50);
        }

        throw new Error('Timed out: ' + name);
    };
    const qs = (selector, scope = document) => scope.querySelector(selector);
    const click = async (selector, scope = document) => {
        const control = await until(() => {
            const element = qs(selector, scope);
            return element && !element.hidden && !element.disabled && element.getBoundingClientRect().width > 0 && element;
        }, selector);
        control.click();
    };
    const pane = () => qs('.pane-focused');
    const draft = () => qs('[data-part=draft]', pane());
    const tabs = () => [...pane().querySelectorAll('.pane-tab')];
    const active = () => qs('.pane-tab.tab-active [role=tab]', pane())?.dataset.tab;
    const setDraft = text => {
        const input = draft();
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
    };
    const keyProbe = (scope, expectedTarget) => {
        const events = [];
        scope.addEventListener('keydown', event => {
            if (event.ctrlKey && event.key.toLowerCase() === 'w') events.push({ trusted: event.isTrusted, target: event.target === expectedTarget });
        }, true);

        return events;
    };
    const trustedKey = async (events, label) => {
        await until(() => events.length === 1, label + ' physical Ctrl+W');
        assert(events[0].trusted && events[0].target, label + ' was not trusted physical key at expected target');
    };

    async function start() {
        const fixture = window.__clawenNativeQA;
        const api = window.go.main.Runtime;
        await until(() => document.body.classList.contains('runtime-live'), 'runtime shell');
        const providers = await api.ListProviderSettings();
        assert(providers.length === 2 && providers.every(item => item.executablePath === fixture.root + '/bin/' + item.id),
            'non-fixture provider resolution');
        await until(() => qs('#onboardingDialog')?.open || localStorage.getItem('clawen.setup.completed.v1') === 'true', 'onboarding');
        if (qs('#onboardingDialog')?.open) await click('#onboardingSkip');
        await until(() => localStorage.getItem('clawen.setup.completed.v1') === 'true', 'onboarding complete');

        const agent = await api.CreateAgent({
            name: 'Physical shortcut QA', avatar: 'black', provider: 'codex',
            purpose: '', persona: '', permissionMode: 'read-only', role: 'general', skillIds: [],
        });
        window.dispatchEvent(new Event('clawen:roster-changed'));
        await click('[data-new-agent-chat="' + agent.id + '"]');
        setDraft('Earlier unsent draft');
        const previous = active();
        const initialCount = tabs().length;

        await click('.pane-focused [data-action=new-tab]');
        setDraft('Current unsent draft');
        assert(tabs().length === initialCount + 1 && active() !== previous, 'independent chat tabs not created');
        const composerKeys = keyProbe(document, draft());
        report('KEYS shortcut-close');
        await trustedKey(composerKeys, 'Composer');
        await until(() => tabs().length === initialCount && active() === previous, 'close only active chat tab');
        assert(draft().value === 'Earlier unsent draft', 'previous draft lost');
        assert((await api.ListSessions('')).length === 0, 'unexpected provider session');
        report('TRUSTED composer Ctrl+W closed only active tab; preserved preceding draft');

        await click('.pane-focused [data-action=new-tab]');
        setDraft('Modal must preserve the tab');
        const modalCount = tabs().length;
        const current = active();
        // QA-only modal exercises native dialog focus and the shortcut guard.
        const dialog = document.createElement('dialog');
        const input = document.createElement('input');
        dialog.append(input);
        document.body.append(dialog);
        dialog.showModal();
        input.focus();
        const modalKeys = keyProbe(document, input);
        report('KEYS shortcut-modal');
        await trustedKey(modalKeys, 'Modal');
        await pause(200);
        assert(dialog.open && tabs().length === modalCount && active() === current, 'native shortcut escaped modal scope');
        dialog.close();
        dialog.remove();

        const output = [];
        let terminalId;
        const unsubscribe = window.runtime.EventsOn('clawen:terminal', event => {
            terminalId = event.id;
            if (event.kind === 'output') output.push(atob(event.data));
        });
        await click('#railTerminal');
        const frame = await until(() => {
            const doc = qs('#terminalFrame')?.contentDocument;
            return doc?.querySelector('.xterm-helper-textarea') && doc;
        }, 'terminal frame');
        await until(() => frame.body.dataset.terminalRunning === 'true' && terminalId, 'native PTY');
        const terminalInput = qs('.xterm-helper-textarea', frame);
        terminalInput.focus();
        const terminalKeys = keyProbe(frame, terminalInput);
        report('KEYS shortcut-terminal');
        await trustedKey(terminalKeys, 'Terminal');
        await until(() => output.join('').includes('CLAWEN_KEY_OK'), 'shell preserved Control-W editing');
        assert(!output.join('').includes('CLAWEN_BAD'), 'Control-W did not erase last shell word');
        assert(tabs().length === modalCount && active() === current, 'terminal shortcut closed chat');
        await click('#closeTerminal', frame);
        unsubscribe?.();
        assert((await api.ListSessions('')).length === 0, 'provider sessions created by shortcut QA');
        report('TRUSTED terminal Ctrl+W erased shell word, chat remained open');
        report('PASS shortcut');
    }

    start().catch(error => report('FAIL ' + error.message)).finally(async () => {
        await pause(400);
        window.runtime.Quit();
    });
})();
