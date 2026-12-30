(() => {
    'use strict';

    const fixture = window.__clawenNativeQA;
    const report = text => window.runtime.LogInfo('CLAWEN_NATIVE_QA ' + text);
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const assert = (ok, message) => { if (!ok) throw new Error(message); };
    const until = async (test, name, timeout = 15000) => {
        for (let elapsed = 0; elapsed < timeout; elapsed += 100) {
            const result = await test();
            if (result) return result;
            await pause(100);
        }

        throw new Error('Timed out: ' + name);
    };
    const qs = (selector, scope = document) => scope.querySelector(selector);
    const click = async (selector, scope = document) => {
        const button = await until(() => {
            const element = qs(selector, scope);
            return element && !element.disabled && !element.hidden && element.getBoundingClientRect().width > 0 && element;
        }, selector);
        button.click();
    };
    const setDraft = async text => {
        const draft = await until(() => qs('[data-part=draft]'), 'composer');
        draft.value = text;
        draft.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const api = () => window.go.main.Runtime;
    const getSessions = () => api().ListSessions('');
    const getSession = async id => (await getSessions()).find(item => item.id === id);
    const status = (id, expected) => until(async () => {
        const item = await getSession(id);
        return item?.status === expected && item;
    }, expected);
    const send = async text => {
        await setDraft(text);
        await click('[data-action=send]');
    };
    const assertMessages = async (id, expected) => {
        return until(async () => {
            const messages = await api().ListMessages(id);
            return messages.filter(m => m.role === 'assistant').map(m => m.content).join('\n').includes(expected) && messages;
        }, 'persisted ' + expected);
    };

    const clickText = async (label, scope = document) => {
        const button = await until(() => [...scope.querySelectorAll('button')].find(element =>
            element.textContent.trim() === label && !element.disabled &&
            element.getBoundingClientRect().width > 0), label);
        button.click();
    };
    function change(selector, value) {
        const element = qs(selector);
        assert(element, 'Missing ' + selector);
        element.value = value;
        element.dispatchEvent(new Event('change', {bubbles: true}));
        element.dispatchEvent(new Event('input', {bubbles: true}));
    }
    async function completeOnboarding({ screenshot = false } = {}) {
        const completed = () => localStorage.getItem('clawen.setup.completed.v1') === 'true';
        // Provider discovery may finish before the runtime-ready event.
        await until(() => qs('#onboardingDialog')?.open || completed(), 'onboarding available or complete');
        if (!qs('#onboardingDialog')?.open) return;

        if (screenshot) {
            report('SCREEN onboarding');
            await pause(1400);
        }

        await click('#onboardingSkip');
        await until(completed, 'onboarding complete');
    }

    const teamRuns = async () => await api().ListTeamRuns('') || [];
    const teamSnapshot = async id => await api().GetTeamRun(id);
    async function nativeTeam() {
        await until(() => document.body.classList.contains('runtime-live'), 'team runtime shell');
        await until(async () => (await api().ListProviders()).length === 2, 'provider list');
        const providers = await api().ListProviderSettings();
        for (const provider of providers) {
            assert(provider.executablePath === fixture.root + '/bin/' + provider.id,
                'Non-fixture CLI resolved: ' + provider.id);
        }
        await completeOnboarding();
        await until(() => qs('#railTasks'), 'native team rail');
        if (fixture.phase === 'team-restart') {
            const runs = await teamRuns();
            assert(runs.length === 1, 'team run not persisted across restart');
            const snapshot = await teamSnapshot(runs[0].id);
            assert(snapshot.run.status === 'completed' && snapshot.attempts.length === 2,
                'completed team state not restored');
            assert(snapshot.run.reportSessionId, 'report session lost across restart');
            await assertMessages(snapshot.run.reportSessionId, 'Native verified explicit team report');
            assert(snapshot.run.sourceSessionId, 'source session lost across restart');
            await until(() => qs('.pane-transcript')?.innerText.includes('Native worker two'), 'persisted inline team rendered');
            const project = (await api().ListProjects()).find(item => item.name === 'Native team fixture');
            assert(project, 'search project not restored');
            const search = await api().SearchProjectHistory({projectId:project.id,query:'dieu phoi native memory'});
            assert(search.hits.length === 1, 'search after restart did not restore source');
            const notes = await api().ListProjectMemory(project.id);
            assert(notes.length === 1 && notes[0].body === 'Native edited decision' && notes[0].revision === 2, 'native memory revision not restored');
            const cache = await api().ContextCacheStats();
            assert(cache.entries === 0 && cache.hits === 0, 'transient cache persisted after restart');
            report('SCREEN team-restored');
            report('PASS team-restart');
            return;
        }

        const agents = [];
        for (const entry of [
            ['Native coordinator', 'black', 'codex', 'code', ['coding']],
            ['Native Claude', 'orange', 'claude', 'code', ['coding']],
            ['Native Codex', 'cat4', 'codex', 'qa', ['testing']],
        ]) {
            agents.push(await api().CreateAgent({
                name: entry[0], avatar: entry[1], provider: entry[2],
                purpose: '', persona: '', permissionMode: 'read-only', role: entry[3], skillIds: entry[4]
            }));
        }
        const [lead, workerOne, workerTwo] = agents;
        const project = await api().CreateProject({
            name: 'Native team fixture', description: '', rootDir: fixture.workspace
        });
        const workspace = (await api().ListWorkspaces(project.id)).find(item => item.path === fixture.workspace);
        assert(workspace, 'fixture workspace missing');
        await api().SetProjectAgents(project.id, [lead.id, workerOne.id, workerTwo.id]);
        window.dispatchEvent(new CustomEvent('clawen:roster-changed'));

        const officeEvents = [], runtimeEvents = [];
        window.addEventListener('clawen:team-office-state', event => officeEvents.push(event.detail));
        const unsubscribe = window.runtime.EventsOn('clawen:team-event', event => runtimeEvents.push(event));
        await until(() => qs('[data-new-agent-chat="' + lead.id + '"]'), 'native lead chat');
        await click('[data-new-agent-chat="' + lead.id + '"]');
        window.dispatchEvent(new CustomEvent('clawen:workspace-open', {
            detail: {id: workspace.id, path: workspace.path},
        }));
        await until(() => qs('.collaboration-summary')?.dataset.mode === 'direct', 'default direct mode');
        await click('.collaboration-summary');
        await click('[data-collaboration-mode=team]');
        await until(() => qs('.collaboration-summary')?.dataset.mode === 'team', 'explicit team mode');
        await send('Native team dependency objective');
        const run = await until(async () => (await teamRuns()).find(item => item.goal === 'Native team dependency objective'),
            'persisted proposed plan');
        const proposal = await teamSnapshot(run.id);
        assert(proposal.run.status === 'proposed', 'run starts without approval');
        assert(proposal.tasks.length === 2 && proposal.tasks.every(task => task.status === 'proposed'),
            'tasks not in proposed state');
        assert(!(proposal.attempts || []).length, 'worker attempt created before approval');
        const sessionsBefore = await getSessions();
        assert(sessionsBefore.length === 2 && sessionsBefore.every(item => item.agentId === lead.id) &&
            sessionsBefore.filter(item => item.teamManaged).length === 1, 'unexpected provider conversation before approval');
        assert(proposal.run.sourceSessionId && proposal.run.projectRouted, 'project routing source association missing');
        assert(proposal.tasks.some(task=>task.requiredSkillIds.includes('coding') && task.assignmentReason === 'Native code fit'), 'skill metadata missing');
        await until(() => qs('.pane-transcript')?.innerText.includes('Native worker one') && qs('.pane-transcript .lead-plan-detail'), 'native inline proposal rendered');
        const details = [...document.querySelectorAll('.pane-transcript .lead-plan-detail')].find(item => item.textContent.includes('Native code fit'));
        assert(details && !details.open, 'assignment metadata should be collapsed');
        details.querySelector('summary').click();
        await until(() => qs('.pane-transcript')?.innerText.includes('Native code fit'), 'assignment details accessible');
        details.querySelector('summary').click();
        report('SCREEN team-preview');
        await pause(1200);
        assert((await getSessions()).length === 2, 'worker provider invoked while waiting for approval');
        await clickText('Approve plan', qs('.pane-transcript'));
        const complete = await until(async () => {
            const current = await teamSnapshot(run.id);
            return current.run.status === 'completed' && current;
        }, 'durable team completion', 30000);
        const [first, second] = [...complete.tasks].sort((a, b) => a.position - b.position);
        assert(first.result === 'Native verified worker one' && second.result === 'Native verified worker two',
            'worker result not persisted');
        assert(second.dependencies.includes(first.id), 'durable dependency lost');
        const attempts = complete.attempts;
        assert(attempts.length === 2 &&
            attempts.find(item => item.taskId === first.id).provider === 'claude' &&
            attempts.find(item => item.taskId === second.id).provider === 'codex', 'worker provider mismatch');
        assert(new Set(attempts.map(item => item.sessionId)).size === 2, 'worker sessions not distinct');
        const sessions = await getSessions();
        assert(sessions.length === 4 && sessions.filter(item => item.teamManaged).length === 3,
            'unexpected or unguarded team conversation');
        for (const attempt of attempts) {
            await assertMessages(attempt.sessionId, attempt.taskId === first.id ? first.result : second.result);
        }
        assert(!complete.run.reportSessionId, 'report automatically launched');
        const history = await api().TeamEvents(run.id, 0);
        assert(history.some(event => event.kind === 'task-queued') &&
            history.filter(event => event.kind === 'attempt-finished').length === 2,
            'durable team lifecycle events missing');
        await until(() => runtimeEvents.some(event => event.kind === 'task-queued') &&
            runtimeEvents.filter(event => event.kind === 'attempt-finished').length === 2, 'native team live events');
        await until(() => officeEvents.some(state => state.tasks?.length === 2 &&
            state.tasks.every(task => task.status === 'completed')), 'office task state reconciled');
        // Inspect the actual office projection when the office is visible.
        if (qs('#panel-office')?.hidden || !presence()?.visible) await click('#railOffice');
        await until(() => {
            const current = presence();
            return current?.team?.sequence >= complete.lastSequence && [workerOne.id, workerTwo.id].every(id =>
                current.agents.some(actor => actor.id === id && actor.teamStatus === null));
        }, 'office receives persisted worker outcomes', 30000);
        await until(() => qs('.pane-transcript')?.innerText.includes('2/2'), 'native task completion rendered');
        report('SCREEN team-complete');
        await clickText('Synthesize report (optional)', qs('.pane-transcript'));
        const reported = await until(async () => {
            const current = await teamSnapshot(run.id);
            return current.run.reportSessionId && current;
        }, 'explicit report session');
        await status(reported.run.reportSessionId, 'completed');
        await assertMessages(reported.run.reportSessionId, 'Native verified explicit team report');
        assert((await getSessions()).length === 5, 'unexpected extra provider invocation');
        await until(() => qs('.pane-transcript')?.innerText.includes('View summary transcript'), 'bound native inline report control');
        unsubscribe?.();
        report('SCREEN team-report');
        const searchable = await api().CreateSession({agentId:lead.id,provider:'codex',workspaceId:workspace.id,workingDir:'',title:'Native history search'});
        await api().Send(searchable.id, 'Native history search fixture');
        await status(searchable.id, 'completed');
        const hit = await api().SearchProjectHistory({projectId:project.id,query:'dieu phoi native memory'});
        assert(hit.hits.length === 1 && hit.hits[0].sessionId === searchable.id, 'accent-folded local search failed');
        const hidden = await api().SearchProjectHistory({projectId:project.id,query:'Native verified worker one'});
        assert(hidden.hits.length === 0, 'team-private history leaked');
        report('native project-scoped search, accent folding and team transcript exclusion verified');
        const note = await api().SaveProjectMemory({projectId:project.id,title:'Native decision',body:'Native reviewed decision',revision:0,sourceMessageId:hit.hits[0].messageId,sourceRevision:hit.hits[0].revision});
        assert(note.sourceSessionId === searchable.id && note.revision === 1, 'memory source not saved');
        const target = await api().CreateSession({agentId:lead.id,provider:'codex',workspaceId:workspace.id,workingDir:'',title:'Native context destination'});
        const ref = {kind:'memory',id:note.id,revision:'1'};
        await api().SendWithContext(target.id,'Native context send fixture',[ref]);
        await status(target.id,'completed');
        const contextHistory = await assertMessages(target.id,'Native verified selected context');
        assert(contextHistory[0].content === 'Native context send fixture', 'context was stored as authored prompt');
        const used = await api().ContextCacheStats();
        assert(used.misses === 1 && used.entries === 1, 'local context cache did not record envelope');
        await api().SaveProjectMemory({projectId:project.id,id:note.id,revision:1,title:'Native decision',body:'Native edited decision'});
        let conflict = false;
        try { await api().SendWithContext(target.id,'Invalid stale context',[ref]); } catch { conflict = true; }
        assert(conflict && (await api().ContextCacheStats()).entries === 0, 'stale source admitted or not invalidated');
        report('native memory provenance, explicit context and cache invalidation verified');
        report('PASS team-first');
    }

    async function nativeV004() {
        await until(() => document.body.classList.contains('runtime-live'), 'V004 shell');
        await until(async () => (await api().ListProviders()).length === 2, 'V004 providers');
        const providers = await api().ListProviderSettings();
        for (const provider of providers) {
            assert(provider.executablePath === fixture.root + '/bin/' + provider.id, 'non-fixture provider');
        }
        await completeOnboarding();
        const native = api();
        const picker = () => qs('.pane-focused .pane-model-menu');
        await until(picker, 'native model picker');
        const model = 'fixture-model';
        const effort = 'high';
        const sourceProvider = '550e8400-e29b-41d4-a716-446655440001';
        const branchProvider = '550e8400-e29b-41d4-a716-446655440002';
        const hosts = () => native.ListWorkspaceHosts();
        const verifyStored = async () => {
            const sessions = await getSessions();
            assert(sessions.length === 2, 'expected exactly source and branch');
            const source = sessions.find(session => session.providerSessionId === sourceProvider);
            const branch = sessions.find(session => session.providerSessionId === branchProvider);
            assert(source && branch && branch.forkSourceSessionId === source.id && branch.forkContextTruncated,
                'fork source, bounded context or provider identity missing');
            for (const session of [source, branch]) {
                assert(session.model === model && session.effort === effort && session.status === 'completed',
                    'durable session options or status missing');
                const messages = await native.ListMessages(session.id);
                assert(messages.length === 6 && messages.every(message => message.model === model && message.effort === effort),
                    'durable model/effort snapshots missing');
            }
            assert((await native.ListMessages(source.id)).at(-2).content === 'v004-later', 'source mutated');
            assert((await native.ListMessages(branch.id)).at(-2).content === 'v004-branch', 'wrapper stored as new user message');
            const profiles = await hosts();
            assert(profiles.length === 2 && profiles.some(host => host.kind === 'local' && host.canExecute)
                && profiles.some(host => host.kind === 'ssh' && host.name === 'Renamed native SSH' && !host.canExecute),
                'host persistence or execution boundary incorrect');
        };
        if (fixture.phase === 'v004-restart') {
            await verifyStored();
            report('SCREEN v004-restored');
            report('PASS v004-restart');
            return;
        }

        assert((await getSessions()).length === 0, 'not a fresh V004 profile');
        const agent = await native.CreateAgent({
            name: 'Native V004', avatar: 'black', provider: 'codex',
            purpose: 'Native V004 fixture', persona: '', permissionMode: 'read-only'
        });
        window.dispatchEvent(new CustomEvent('clawen:roster-changed'));
        await click('[data-agent="' + agent.id + '"]');
        await until(() => qs('[data-part=agent-choice]')?.innerText.includes('Native V004'), 'V004 selected agent');
        const catalog = await native.ListProviderModelCapabilities('codex');
        assert(catalog.source === 'local-cache' && catalog.models.length === 1 && catalog.models[0].id === model,
            'not reading the fixture local model catalog');
        await click('.pane-model-menu summary');
        await click('[data-action=select-model][data-value=fixture-model]');
        const slider = await until(() => {
            const input = picker()?.querySelector('input[type=range].model-effort-slider');
            return input && !input.disabled && input.getBoundingClientRect().width > 0 && input;
        }, 'reasoning slider');
        assert(slider.min === '0' && slider.max === '2' && slider.step === '1'
            && slider.value === '0', 'fixture catalog should expose Default, Medium, High');
        slider.focus();
        slider.value = slider.max;
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        assert(slider.getAttribute('aria-valuetext') === 'High'
            && qs('.model-effort-value')?.innerText === 'High', 'slider preview not exposed');
        slider.dispatchEvent(new Event('change', { bubbles: true }));
        await until(() => picker()?.querySelector('summary')?.innerText.includes('High'), 'selected effort');
        report('SCREEN v004-model');
        if (picker()?.open) await click('.pane-model-menu summary');
        await send('v004-large');
        const source = await until(async () => (await getSessions()).find(session => session.status === 'completed'),
            'V004 first model turn', 35000);
        assert(source.model === model && source.effort === effort && source.providerSessionId === sourceProvider,
            'native model selection not persisted');
        await click('.pane-model-menu summary');
        await until(() => qs('[data-action=select-model][data-value=""]')?.disabled
            && qs('.model-effort-slider')?.disabled, 'started model and effort lock');
        assert(qs('.model-note').innerText.includes('This session has started'), 'missing started model explanation');
        let rejected = false;
        try { await native.SetSessionModelOptions(source.id, '', ''); } catch { rejected = true; }
        assert(rejected, 'native binding accepted model reset on started session');
        await click('.pane-model-menu summary');

        await send('v004-anchor');
        const anchorHistory = await assertMessages(source.id, 'v004-anchor-result');
        await status(source.id, 'completed');
        const anchor = anchorHistory.find(message => message.content === 'v004-anchor-result');
        assert(anchor, 'missing branch boundary');
        await send('v004-later');
        await assertMessages(source.id, 'v004-later-result');
        await status(source.id, 'completed');
        const boundary = '[data-message-id="' + anchor.id + '"] [data-action=branch-message]';
        await click(boundary);
        await until(() => qs('.chat-fork-dialog[open]')?.innerText.includes('4 messages'), 'bounded branch preview');
        await click('.fork-dialog-submit');
        const branch = await until(async () => (await getSessions()).find(session => session.forkSourceSessionId === source.id),
            'native fork persisted');
        assert(!branch.providerSessionId && branch.forkMode === 'branch' && branch.forkContextTruncated,
            'fork reused provider or lost bounded context flag');
        assert((await native.ListMessages(branch.id)).length === 4, 'incorrect branch boundary');
        await until(() => qs('.fork-origin')?.innerText.includes('Branched chat'), 'native branch opened');
        report('SCREEN v004-branch');
        await send('v004-branch');
        await assertMessages(branch.id, 'v004-branch-result');
        await status(branch.id, 'completed');

        const initialHosts = await hosts();
        assert(initialHosts.length === 1 && initialHosts[0].id === 'local' && initialHosts[0].canExecute,
            'local built-in host missing');
        const wsl = await native.SaveWorkspaceHost({
            name: 'Native WSL', kind: 'wsl', distribution: 'Fixture distro', projectPath: '/home/fixture'
        });
        const ssh = await native.SaveWorkspaceHost({
            name: 'Native SSH', kind: 'ssh', host: 'fixture.invalid', user: 'fixture', port: 2222, projectPath: '/srv/fixture'
        });
        assert(!wsl.canExecute && !ssh.canExecute && (await hosts()).length === 3, 'remote host execution enabled');
        const edited = await native.SaveWorkspaceHost({
            id: ssh.id, name: 'Renamed native SSH', kind: 'ssh', host: 'fixture.invalid',
            user: 'fixture', port: 2222, projectPath: '/srv/fixture'
        });
        assert(edited.id === ssh.id, 'host edit duplicated profile');
        rejected = false;
        try { await native.DeleteWorkspaceHost('local'); } catch { rejected = true; }
        assert(rejected, 'built-in local host can be removed');
        await native.DeleteWorkspaceHost(wsl.id);
        await click('#settingsBottom');
        await click('[data-section=hosts]');
        await until(() => qs('#providerSettingsPage')?.innerText.includes('Renamed native SSH'), 'render persisted host');
        assert(qs('#providerSettingsPage').innerText.includes('read-only chat after explicit CLI discovery') &&
            qs('#providerSettingsPage').innerText.includes('Team tasks and project edits remain local'), 'missing remote boundaries');
        report('SCREEN v004-hosts');
        await verifyStored();
        report('PASS v004-first');
    }

    async function start() {
        if (fixture.phase.startsWith("v004-")) return nativeV004();
        if (fixture.phase.startsWith("team-")) return nativeTeam();
        if (fixture.phase === 'terminal-input') {
            await until(() => typeof api()?.OpenTerminal === 'function' && qs('#railTerminal'), 'native terminal binding');
            await completeOnboarding();
            return terminalInput();
        }
        await until(() => document.body.classList.contains('runtime-live'), 'runtime shell');
        await until(async () => (await api().ListProviders())?.length >= 2, 'provider list');
        if (!fixture.realPicker) api().PickWorkspace = async () => fixture.workspace;
        const providers = await api().ListProviderSettings();
        for (const provider of providers) {
            assert(provider.executablePath === fixture.root + '/bin/' + provider.id,
                'Non-fixture CLI resolved: ' + provider.id);
        }

        await completeOnboarding({ screenshot: true });

        // Verify the actual GTK/WebKit document reload, not only Chromium.
        if (fixture.phase === 'first') {
            const marker = 'clawen.native-qa.locale-phase';
            const phase = sessionStorage.getItem(marker);
            if (phase !== 'done') {
                if (!phase) {
                    assert(document.documentElement.lang === 'en', 'English must be default');
                    await until(() => localStorage.getItem('clawen.setup.completed.v1') === 'true', 'onboarding complete');
                    await click('#settingsBottom');
                } else {
                    await until(() => !qs('#providerSettingsPage')?.hidden, 'restore settings after language change');
                }

                if (phase === 'english-requested') {
                    assert(document.documentElement.lang === 'en', 'English reload must persist');
                    await click('#settingsBack');
                    sessionStorage.setItem(marker, 'done');
                    report('native English/Vietnamese language reload and settings restoration verified');
                } else {
                    const language = await until(() => qs('.settings-language'), 'language picker');
                    const next = phase === 'vietnamese-requested' ? 'en' : 'vi';
                    assert(document.documentElement.lang === (phase ? 'vi' : 'en'), 'incorrect language after native reload');
                    sessionStorage.setItem(marker, next === 'vi' ? 'vietnamese-requested' : 'english-requested');
                    language.value = next;
                    language.dispatchEvent(new Event('change', { bubbles: true }));
                    return;
                }
            }
        }

        const chrome = await until(() => {
            const grip = qs('#nativeWindowChrome .window-drag-grip');
            return grip && grip.getBoundingClientRect().width > 0 &&
                !qs('#nativeWindowChrome').parentElement.matches('.provider-settings-topbar') && grip;
        }, 'native window chrome');
        assert(window.wails.flags.enableResize === true, 'Wails native edge resizing disabled');
        assert(getComputedStyle(chrome).getPropertyValue('--wails-draggable').trim() === 'drag', 'native grip is not draggable');
        assert(getComputedStyle(qs('#windowClose')).getPropertyValue('--wails-draggable').trim() === 'no-drag', 'close is draggable');
        const close = qs('#windowClose');
        const closeBox = close.getBoundingClientRect();
        assert(closeBox.right <= innerWidth - 4 && close.contains(document.elementFromPoint(closeBox.x + closeBox.width / 2, closeBox.y + closeBox.height / 2)),
            'native close button clipped: ' + JSON.stringify({right: closeBox.right, viewport: innerWidth}));
        assert(typeof await window.runtime.WindowIsMaximised() === 'boolean', 'native window state unavailable');
        assert(qs('#nativeWindowChrome').parentElement.matches('.pane-tabbar, .panel-header, .native-window-fallback'),
            'window controls mounted outside existing chrome');
        report('native frameless controls and drag/resize bridge verified');

        await click('#settingsBottom');
        await until(() => qs('#providerSettingsPage') && !qs('#providerSettingsPage').hidden, 'native settings route');
        assert(!qs('#providerSettingsPage').matches('dialog'), 'settings is still modal');
        await until(() => qs('#nativeWindowChrome')?.parentElement.matches('.provider-settings-topbar'), 'native settings window chrome');
        await click('[data-section=providers]');
        await until(() => qs('#providerSettingsPage .provider-card'), 'native provider list');
        await click('#settingsBack');
        await until(() => qs('#providerSettingsPage').hidden && !qs('#nativeWindowChrome')?.parentElement.matches('.provider-settings-topbar'), 'native return from settings');
        report('native settings route, provider list, window controls and return verified');

        if (fixture.phase === 'restart') return restart();

        let agent;
        if (typeof api().CreateAgent === 'function') {
            agent = await api().CreateAgent({
                name: 'Fixture planner', avatar: 'black', purpose: 'Planner',
                persona: '', provider: 'codex', permissionMode: 'read-only'
            });
            window.dispatchEvent(new CustomEvent('clawen:roster-changed'));
            await click('[data-agent="' + agent.id + '"]');
            await until(() => qs('[data-part=agent-choice]')?.innerText.includes('Fixture planner'), 'selected real agent');
        }

        // A generic conversation must be directly sendable without
        // selecting a user project folder, even on first launch.
        assert((await getSessions()).length === 0, 'fresh profile already contains sessions');
        await setDraft('fixture-success');
        assert(!qs('[data-action=send]').disabled, 'send must be enabled before arrival');
        await until(() => {
            const draft = qs('[data-draft-tab]');
            return draft && draft.getBoundingClientRect().width > 0;
        }, 'unsent draft visible in agent sidebar');
        report('SCREEN sidebar-before-send');

        await click('[data-action=send]');
        if (!presence()?.summon?.ready) {
            assert(qs('[data-queued-prompt]'), 'queued thinking not shown');
            assert((await getSessions()).length === 0, 'CLI execution started before arrival');
        }
        await until(() => {
            const actor = presence()?.agents.find(item => item.id === agent.id);
            return ['seatedIdle', 'typing'].includes(actor?.mode);
        }, 'actual agent seated before first send', 30000);
        report('queue accepted immediately; actual arrival gates dispatch');
        const session = await until(async () => (await getSessions()).at(0), 'durable session');
        if (agent) assert(session.agentId === agent.id, 'real roster agent not used');
        assert(session.personal && !session.workspaceId && !session.projectId, 'generic chat should be personal');
        assert(session.workingDir.startsWith(fixture.root + '/data/clawen/personal-chat/'), 'unexpected personal workspace');
        assert(!qs('.chat-pane').innerText.includes(session.workingDir), 'private app workspace path leaked into composer');
        report('first personal chat sent without selecting a folder');

        assert(session.provider === 'codex', 'unexpected provider');
        await until(() => {
            const row = qs('[data-session="' + session.id + '"]');
            return row && row.getBoundingClientRect().width > 0 && !qs('[data-draft-tab]');
        }, 'saved chat promoted in sidebar');

        await status(session.id, 'completed');
        await assertMessages(session.id, 'fixture-stream-complete');
        await assertToolActivity(session.id);
        await until(() => qs('.pane-transcript')?.innerText.includes('fixture-stream-complete'), 'native rendered stream');
        report('SCREEN streamed');
        report('completed first turn');
        await verifyOfficeDetach(session);

        await send('fixture-stop');
        await status(session.id, 'running');
        await until(async () => (await api().ListMessages(session.id)).some(m => m.content.includes('fixture-stop-partial')), 'partial data');
        await verifyOfficePlayback(session.agentId);
        assert((await getSession(session.id)).status === 'running', 'long turn stopped before video verification');
        await click('[data-action=cancel]');
        await status(session.id, 'cancelled');
        await assertMessages(session.id, 'fixture-stop-partial');
        report('cancelled streamed turn');

        await click('.tab-active [data-action=close-tab]');
        await until(() => presence()?.agents.find(actor => actor.id === session.agentId)?.desired === 'absent',
            'closed last actual tab leaves office');
        report('office presence desired absent after closing last tab');
        await click('#railOffice');
        await click('[data-session="' + session.id + '"]');

        await send('fixture-retry');
        await status(session.id, 'failed');
        const firstFailure = (await api().ListMessages(session.id)).filter(m => m.role === 'assistant').at(-1);
        assert(firstFailure.status === 'failed', 'failed turn not persisted');
        const retry = qs('[data-action=retry]');
        if (retry && !retry.hidden && retry.getBoundingClientRect().width > 0) retry.click();
        else await send('fixture-retry');
        await status(session.id, 'completed');
        const messages = await assertMessages(session.id, 'fixture-retry-complete');
        assert(messages.filter(m => m.role === 'assistant').at(-1).turnId !== firstFailure.turnId, 'retry reused turn');
        report('retry persisted new turn');

        await send('fixture-resume');
        await assertMessages(session.id, 'fixture-resume-complete');
        const resumed = await status(session.id, 'completed');
        assert(resumed.providerSessionId === '550e8400-e29b-41d4-a716-446655440000', 'resume ID lost');
        await assertMessages(session.id, 'fixture-resume-complete');
        report('resume complete');

        await terminal();
        report('SCREEN terminal-closed');
        report('PASS first');
    }

    function presence() {
        return qs('#officeFrame')?.contentWindow?.clawenDemo?.getPresence?.();
    }

    async function verifyOfficeDetach(session) {
        const officeWindow = window.go.main.OfficeWindow;
        assert(typeof officeWindow?.Active === 'function', 'office window binding missing');
        assert(!(await officeWindow.Active()), 'office must open docked by default');
        if (qs('#railOffice').getAttribute('aria-pressed') !== 'true') await click('#railOffice');

        const arrivals = [];
        const unsubscribe = window.runtime.EventsOn('clawen:office-window-event', event => {
            if (event.type === 'arrived') arrivals.push(event);
        });
        try {
            await click('#detachOffice');
            await until(() => document.documentElement.dataset.officeDetached === 'true', 'second native office window ready', 40000);
            assert(await officeWindow.Active(), 'office process not tracked');
            assert(qs('#panel-office').hidden, 'docked canvas remained visible beside detached office');

            await send('fixture-detached');
            await until(() => arrivals.some(event => event.id === session.agentId), 'desk arrival relayed from native office', 30000);
            await status(session.id, 'completed');
            await assertMessages(session.id, 'fixture-detached-complete');
            report('SCREEN office-detached');
            await pause(900);

            await click('#railOffice');
            await until(async () => !(await officeWindow.Active()) && !qs('#panel-office').hidden,
                'native office closes and mounts in the IDE again');
            assert(!document.documentElement.dataset.officeDetached, 'detached marker remained after docking');
            report('native office detached, relayed arrival, completed a fixture turn, and docked again');
        } finally {
            unsubscribe();
        }
    }

    async function verifyOfficePlayback(agentId) {
        if (qs('#railOffice').getAttribute('aria-pressed') !== 'true') await click('#railOffice');

        await until(() => {
            const actor = presence()?.agents.find(item => item.id === agentId);
            return actor?.desired === 'work' && actor.mode === 'typing';
        }, 'running agent typing in office', 30000);

        const screen = await until(() => presence()?.screens.find(item =>
            item.id === agentId && item.key === 'work-file' && item.blob && item.ready >= 2 && !item.paused),
            'native WebKit file-work monitor video', 20000);

        await pause(1200);
        const advanced = await until(() => presence()?.screens.find(item => item.id === agentId &&
            item.key === 'work-file' && item.blob && item.ready >= 2 && !item.paused && Math.abs(item.time - screen.time) > 0.1),
            'native WebKit monitor video advancement', 3000);

        report('office video active ' + JSON.stringify({ key: advanced.key, ready: advanced.ready,
            blob: advanced.blob, before: screen.time, after: advanced.time }));
        report('SCREEN office');
        const browserScreen = await until(() => presence()?.screens.find(item =>
            item.id === agentId && item.key === 'work-browser' && item.blob && item.ready >= 2 && !item.paused),
            'native WebKit browser-work monitor switch', 20000);
        report('office switched to actual web-search screen ' + browserScreen.key);
    }

    async function assertToolActivity(sessionId) {
        if (typeof api().ListToolActivity !== 'function') return;

        const tools = await api().ListToolActivity(sessionId);
        assert(tools.some(tool => tool.toolCategory === 'command' && tool.toolStatus === 'completed'), 'redacted tool lifecycle missing');
        assert(tools.some(tool => tool.toolAction === 'read-file' && tool.startedAt > 0 && tool.updatedAt >= tool.startedAt),
            'semantic action and measured timestamps missing');
        assert(!JSON.stringify(tools).includes('QA_SENTINEL_RAW'), 'raw tool data was persisted');
        report('redacted tool history verified');
    }

    async function terminalInput() {
        const output = [];
        const input = [];
        let terminalId;
        let unsubscribe = window.runtime.EventsOn('clawen:terminal', event => {
            terminalId = event.id;
            if (event.kind === 'output') output.push(new Uint8Array([...atob(event.data)].map(c => c.charCodeAt(0))));
        });

        const text = () => new TextDecoder().decode(Uint8Array.from(output.flatMap(bytes => [...bytes])));
        const bytes = () => [...new TextEncoder().encode(input.join(''))].map(n => n.toString(16).padStart(2,'0')).join(' ');
        await click('#railTerminal');
        const frame = await until(() => {
            const document = qs('#terminalFrame')?.contentDocument;
            return document?.querySelector('#chooseWorkspace') && document?.querySelector('.xterm-helper-textarea') && document;
        }, 'terminal input fixture frame');
        const bridge = frame.defaultView.go?.main?.Runtime || api();
        bridge.PickWorkspace = async () => fixture.workspace;
        const write = bridge.WriteTerminal.bind(bridge);
        bridge.WriteTerminal = async (id,data) => { input.push(data); return write(id,data); };
        await until(() => frame.body.dataset.terminalRunning === 'true' && !!terminalId, 'terminal launch on explicit dock open');
        await click('#closeTerminal', frame);
        await until(() => !qs('#openTerminal', frame).disabled, 'terminal restart available');
        output.length = 0;
        terminalId = undefined;
        await click('#chooseWorkspace', frame);
        await click('#openTerminal', frame);
        await until(() => terminalId && output.length, 'native PTY initial output');
        const target = frame.querySelector('.xterm-helper-textarea');
        target.addEventListener('keydown', event => {
            if (event.key === ' ' || event.key === '\u00a0' || event.code === 'Space') {
                report('SPACE_KEY ' + JSON.stringify({ key: event.key, code: event.code, keyCode: event.keyCode,
                    isComposing: event.isComposing, alt: event.altKey, shift: event.shiftKey }));
            }
        }, true);
        target.focus();
        report('KEYS ascii');
        await until(() => text().includes('.clawen-native-qa'), 'ASCII ls output');
        report('ASCII_BYTES ' + bytes());
        const ascii = input.join('');
        assert(ascii.includes('ls -a'), 'physical ASCII space not preserved');
        report('KEYS printf');
        await until(() => text().includes('CLAWEN_SPACE_OK'), 'printf fixture');
        report('PRINTF_BYTES ' + bytes());
        let offset = input.join('').length;
        let outputOffset = text().length;
        report('KEYS nbsp');
        await until(() => text().slice(outputOffset).includes('.clawen-native-qa'), 'physical NBSP normalized to ASCII ls output');
        const normalized = input.join('').slice(offset);
        assert(normalized === 'ls -a\r', 'physical NBSP not converted exactly once');
        assert(!text().slice(outputOffset).includes('command not found'), 'shell rejected normalized space');
        report('NBSP_NORMALIZED_BYTES ' + [...new TextEncoder().encode(normalized)].map(n => n.toString(16).padStart(2,'0')).join(' '));

        // Pasted Unicode data must remain untouched, including quoted NBSP.
        offset = input.join('').length;
        outputOffset = text().length;
        const clip = new frame.defaultView.DataTransfer();
        clip.setData('text/plain', "printf 'CLAWEN_%s' 'PASTE\u00a0OK'");
        target.dispatchEvent(new frame.defaultView.ClipboardEvent('paste', { clipboardData: clip, bubbles: true, cancelable: true }));
        await until(() => input.join('').slice(offset).includes('PASTE\u00a0OK'), 'quoted clipboard NBSP preserved');
        report('KEYS paste-enter');
        await until(() => text().slice(outputOffset).includes('CLAWEN_PASTE\u00a0OK'), 'quoted Unicode paste output');
        report('PASTE_PRESERVED_BYTES ' + [...new TextEncoder().encode(input.join('').slice(offset))].map(n => n.toString(16).padStart(2,'0')).join(' '));
        await click('#closeTerminal', frame);
        unsubscribe?.();
        report('PASS terminal-input');
    }

    async function terminal() {
        const output = [];
        let terminalId;
        const unsubscribe = window.runtime.EventsOn('clawen:terminal', event => {
            terminalId = event.id;
            if (event.kind === 'output') output.push(atob(event.data));
        });

        await click('#railTerminal');
        const frame = await until(() => {
            const document = qs('#terminalFrame')?.contentDocument;
            return document?.querySelector('#chooseWorkspace') && document?.querySelector('.xterm-helper-textarea') && document;
        }, 'terminal frame');
        await until(() => frame.body.dataset.terminalRunning === 'true' && !!terminalId, 'terminal launch on explicit dock open');
        await click('#closeTerminal', frame);
        await until(() => !qs('#openTerminal', frame).disabled, 'terminal restart available');
        output.length = 0;
        terminalId = undefined;
        if (fixture.realPicker) report('PICK terminal');
        else {
            const terminalBridge = frame.defaultView.go?.main?.Runtime;
            if (terminalBridge) terminalBridge.PickWorkspace = async () => fixture.workspace;
            report('fixture picker seam terminal');
        }
        await click('#chooseWorkspace', frame);
        await click('#openTerminal', frame);
        await until(() => terminalId && output.length, 'native PTY initial output');
        await api().WriteTerminal(terminalId, "printf '%s%s\\n' CLAWEN_NATIVE_ PTY_OK\n");
        await until(() => output.join('').includes('CLAWEN_NATIVE_PTY_OK'), 'native PTY output');
        report('SCREEN terminal');
        await pause(1300);
        await click('#closeTerminal', frame);
        await until(() => !qs('#openTerminal', frame).disabled, 'Terminal close');
        unsubscribe?.();
        await click('#hideTerminal', frame);
        report('terminal ready, output, close');
    }

    async function restart() {
        const session = await until(async () => (await getSessions()).at(0), 'restart durable session');
        const messages = await assertMessages(session.id, 'fixture-stream-complete');
        await assertToolActivity(session.id);
        assert(messages.some(m => m.status === 'cancelled'), 'cancelled turn not restored');
        assert(messages.some(m => m.status === 'failed'), 'failed turn not restored');
        assert(messages.some(m => m.content === 'fixture-retry-complete'), 'retry lost');
        assert(messages.some(m => m.content === 'fixture-resume-complete'), 'resume lost');
        assert(session.personal, 'personal context lost after restart');
        assert(session.providerSessionId === '550e8400-e29b-41d4-a716-446655440000', 'resume ID lost after restart');
        report('SCREEN restart');
        report('PASS restart');
    }

    start().catch(error => report('FAIL ' + error.message)).finally(async () => {
        await pause(2200);
        window.runtime.Quit();
    });
})();
