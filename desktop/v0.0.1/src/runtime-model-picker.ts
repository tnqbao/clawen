import { translate } from './i18n.js';
import { providerMark } from './provider-mark.js';
import { create } from './runtime-chat-view.js';
import { providerAvailable, type Provider } from './runtime-client.js';

export interface ModelChoice {
    id: string;
    label: string;
    efforts: string[];
    defaultEffort: string;
    availability: 'catalog-listed' | 'unknown';
}

export interface ModelCapabilities {
    provider: string;
    source: 'local-cache' | 'documented' | 'default-only';
    models: ModelChoice[];
    fastSupported: boolean;
    fastReason: string;
}

export interface ModelOptions {
    model?: string;
    effort?: string;
}

export interface PickerState extends ModelOptions {
    tabId: string;
    provider?: Provider;
    capabilities?: ModelCapabilities;
    loading: boolean;
    unavailable: boolean;
    locked: boolean;
    busy: boolean;
    teamManaged: boolean;
    supported: boolean;
}

export const modelAction = {
    model: 'select-model',
    newChat: 'new-model-chat',
} as const;

type ModelAction = typeof modelAction[keyof typeof modelAction];

export const MODEL_EFFORT_CHANGE = 'clawen:model-effort-change';

export function modelSelectionDisabled(state: PickerState): boolean {
    return !state.supported || state.teamManaged || !providerAvailable(state.provider)
        || state.busy || state.locked || state.loading || state.unavailable;
}

export function selectedModelOptions(tab: ModelOptions, session?: ModelOptions): Required<ModelOptions> {
    const source = session ?? tab;

    return {model: source.model ?? '', effort: source.effort ?? ''};
}

export function allowsSelection(state: PickerState, model: string, effort: string): boolean {
    if (modelSelectionDisabled(state)) return false;
    if (!model) return !effort;

    const selected = state.capabilities?.models.find(item => item.id === model);
    return !!selected && (!effort || selected.efforts.includes(effort));
}

function samePickerState(previous: PickerState, next: PickerState): boolean {
    return previous.tabId === next.tabId && previous.provider === next.provider
        && previous.capabilities === next.capabilities
        && previous.model === next.model && previous.effort === next.effort
        && previous.loading === next.loading && previous.unavailable === next.unavailable
        && previous.locked === next.locked && previous.busy === next.busy
        && previous.teamManaged === next.teamManaged && previous.supported === next.supported;
}

export function effortLabel(value: string): string {
    switch (value) {
        case 'low': return translate('runtime_model_picker_low');
        case 'medium': return translate('runtime_model_picker_medium');
        case 'high': return translate('runtime_model_picker_high');
        case 'xhigh': return translate('runtime_model_picker_extra_high');
        case 'max': return translate('runtime_model_picker_max');
        default: return translate('runtime_model_picker_default');
    }
}

function choice(action: ModelAction, value: string, label: string, selected: boolean, disabled: boolean): HTMLButtonElement {
    const button = create('button', 'model-choice') as HTMLButtonElement;
    button.type = 'button';
    button.dataset.action = action;
    button.dataset.value = value;
    button.setAttribute('aria-pressed', String(selected));
    button.disabled = disabled;
    button.append(create('span', 'model-choice-label', label));
    if (selected) button.append(create('span', 'model-choice-check', '✓'));

    return button;
}

function chevron(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('control-chevron');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'm5 8 5 5 5-5');
    svg.append(path);

    return svg;
}

export class ModelPicker {
    readonly root = create('details', 'pane-menu pane-model-menu') as HTMLDetailsElement;
    readonly summary = create('summary', 'model-summary');
    private readonly menu = create('div', 'pane-options model-options');
    private readonly input = create('input', 'model-search') as HTMLInputElement;
    private readonly choices = create('div', 'model-choices');
    private readonly effort = create('div', 'model-effort');
    private readonly effortSlider = create('input', 'model-effort-slider') as HTMLInputElement;
    private readonly effortCurrent = create('span', 'model-effort-value');
    private readonly effortLast = create('span', 'model-effort-end');
    private effortSteps: string[] = [];
    private effortDefault = '';
    private restoreEffortFocus = false;
    private readonly note = create('p', 'model-note');
    private readonly heading = create('div', 'model-menu-heading');
    private state?: PickerState;

    constructor() {
        this.input.type = 'search';
        this.input.placeholder = translate('runtime_model_picker_search_models');
        this.input.setAttribute('aria-label', translate('runtime_model_picker_search_models_alternative'));
        this.choices.setAttribute('role', 'group');
        this.choices.setAttribute('aria-label', translate('runtime_model_picker_models'));
        this.effort.setAttribute('role', 'group');
        const effortTitle = translate('runtime_model_picker_reasoning_effort');
        this.effort.setAttribute('aria-label', effortTitle);
        const effortHeader = create('div', 'model-effort-header');
        effortHeader.append(create('strong', 'model-section-label', effortTitle), this.effortCurrent);
        this.effortSlider.type = 'range';
        this.effortSlider.min = '0';
        this.effortSlider.step = '1';
        this.effortSlider.setAttribute('aria-label', effortTitle);
        const effortEnds = create('div', 'model-effort-ends');
        effortEnds.append(create('span', '', translate('runtime_model_picker_default')), this.effortLast);
        this.effort.append(effortHeader, this.effortSlider, effortEnds);
        this.effortSlider.addEventListener('input', () => this.updateEffortValue());
        this.effortSlider.addEventListener('change', () => this.commitEffort());
        this.note.setAttribute('role', 'status');
        this.menu.append(this.heading, this.input, this.choices, this.effort, this.note);
        this.root.append(this.summary, this.menu);
        this.input.addEventListener('input', () => this.renderChoices());
        this.root.addEventListener('toggle', () => {
            if (this.root.open && !this.input.hidden) this.input.focus({ preventScroll: true });
        });
        this.root.addEventListener('keydown', event => this.keyboard(event));
    }

    private keyboard(event: KeyboardEvent): void {
        if (event.target === this.effortSlider) return;
        if (!this.root.open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
        const options = [...this.choices.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        if (!options.length) return;
        const index = options.indexOf(document.activeElement as HTMLButtonElement);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const start = index === -1 && delta === -1 ? 0 : index;
        const next = (start + delta + options.length) % options.length;
        event.preventDefault();
        options[next].focus();
    }

    update(state: PickerState): void {
        const previous = this.state;
        this.state = state;
        this.root.hidden = state.teamManaged || !state.provider || !state.supported;
        const model = state.capabilities?.models.find(item => item.id === state.model);
        const selected = model?.label || state.model || translate('runtime_model_picker_default_model');
        const name = selected + (state.effort ? ' · ' + effortLabel(state.effort) : '');
        this.summary.title = (state.provider?.name || '') + ' · ' + name;
        this.summary.setAttribute('aria-label', translate('runtime_model_picker_select_model') + ': ' + this.summary.title);
        if (previous && samePickerState(previous, state)) return;

        if (previous && previous.tabId !== state.tabId) {
            this.input.value = '';
            this.root.open = false;
            this.restoreEffortFocus = false;
        }

        if (previous?.provider?.id !== state.provider?.id) this.input.value = '';
        this.root.dataset.tab = state.tabId;
        this.root.dataset.provider = state.provider?.id || '';
        const focus = this.root.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
        const action = focus?.dataset.action;
        const value = focus?.dataset.value;
        this.summary.replaceChildren();
        if (state.provider) this.summary.append(providerMark(state.provider.id));
        this.summary.append(create('span', 'model-summary-label', name), chevron());
        this.heading.replaceChildren(create('strong', '', state.provider?.name || translate('runtime_model_picker_model')), create('span', '', translate('runtime_model_picker_chat_model')));
        this.renderChoices();
        this.renderEffort();
        if (action && this.root.open) {
            const target = [...this.menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].find(button => button.dataset.action === action && button.dataset.value === value);
            (target || this.summary).focus({ preventScroll: true });
        }
    }

    private renderChoices(): void {
        const state = this.state;
        if (!state) return;
        const available = providerAvailable(state.provider);
        const models = state.capabilities?.models || [];
        const disabled = modelSelectionDisabled(state);
        const search = this.input.value.trim().toLocaleLowerCase();
        const match = (value: string) => !search || value.toLocaleLowerCase().includes(search);
        this.input.hidden = !models.length || !available;
        this.input.disabled = state.loading;
        const buttons: HTMLElement[] = [];
        const defaultLabel = translate('runtime_model_picker_provider_default');
        if (match(defaultLabel)) buttons.push(choice(modelAction.model, '', defaultLabel, !state.model, disabled));
        for (const model of models) {
            if (!match(model.label + ' ' + model.id)) continue;
            const button = choice(modelAction.model, model.id, model.label, state.model === model.id, disabled);
            button.title = model.id;
            if (model.availability === 'unknown') {
                button.append(create('small', 'model-choice-source', translate('runtime_model_picker_access_unverified')));
            }
            buttons.push(button);
        }

        if (!buttons.length) buttons.push(create('p', 'pane-options-empty', translate('runtime_model_picker_no_matching_models')));
        this.choices.replaceChildren(...buttons);

        let note = '';
        if (!available) note = translate('runtime_model_picker_cli_unavailable_check_provider_settings');
        else if (state.locked) note = translate('runtime_model_picker_this_session_has_started_new_chats_can');
        else if (state.busy) note = translate('runtime_model_picker_wait_until_the_current_request_finishes');
        else if (state.loading) note = translate('runtime_model_picker_checking_the_local_model_catalog');
        else if (state.unavailable) note = translate('runtime_model_picker_could_not_check_the_model_catalog_the');
        else if (state.model && !models.some(model => model.id === state.model)) note = translate('runtime_model_picker_saved_model_is_not_in_the_current');
        else if (state.capabilities?.source === 'local-cache') note = translate('runtime_model_picker_local_cli_catalog_actual_account_access_is');
        else if (state.capabilities?.source === 'documented') note = translate('runtime_model_picker_documented_cli_models_actual_account_access_is');
        else note = translate('runtime_model_picker_no_verified_model_list_the_cli_chooses');
        this.note.textContent = note;
        if (state.locked && !state.teamManaged) {
            const button = create('button', 'model-new-chat', translate('runtime_model_picker_new_chat_to_change_model')) as HTMLButtonElement;
            button.type = 'button';
            button.dataset.action = modelAction.newChat;
            this.note.append(button);
        }
    }

    private updateEffortValue(): void {
        const index = this.effortSlider.valueAsNumber;
        const selected = this.effortSteps[index] ?? '';
        const label = selected ? effortLabel(selected) : this.effortDefault;
        this.effortCurrent.textContent = label;
        this.effortSlider.setAttribute('aria-valuetext', label);
        this.effortSlider.title = label;
        const last = Math.max(1, this.effortSteps.length - 1);
        this.effortSlider.style.setProperty('--effort-progress', (index / last * 100) + '%');
    }

    private commitEffort(): void {
        const state = this.state;
        if (!state || modelSelectionDisabled(state)) return;

        const effort = this.effortSteps[this.effortSlider.valueAsNumber];
        if (effort === undefined || effort === (state.effort ?? '')) return;

        this.restoreEffortFocus = document.activeElement === this.effortSlider;
        this.root.dispatchEvent(new CustomEvent<string>(MODEL_EFFORT_CHANGE, { bubbles: true, detail: effort }));
    }

    private renderEffort(): void {
        const state = this.state;
        if (!state) return;

        const model = state.capabilities?.models.find(item => item.id === state.model);
        this.effort.hidden = !model?.efforts.length;
        if (!model?.efforts.length) {
            this.effortSteps = [];
            this.restoreEffortFocus = false;
            return;
        }

        // Default is a separate request option, not a fabricated effort level.
        this.effortSteps = ['', ...model.efforts];
        this.effortDefault = model.defaultEffort
            ? translate('runtime_model_picker_default') + ' · ' + effortLabel(model.defaultEffort)
            : translate('runtime_model_picker_default');
        const disabled = modelSelectionDisabled(state);
        const selected = this.effortSteps.indexOf(state.effort ?? '');
        this.effortSlider.max = String(this.effortSteps.length - 1);
        this.effortSlider.value = String(Math.max(0, selected));
        this.effortSlider.disabled = disabled;
        this.effortLast.textContent = effortLabel(model.efforts[model.efforts.length - 1]);
        this.updateEffortValue();

        if (!disabled && this.restoreEffortFocus) {
            if (this.root.open && (document.activeElement === document.body || document.activeElement === this.effortSlider)) {
                this.effortSlider.focus({ preventScroll: true });
            }
            this.restoreEffortFocus = false;
        }
    }
}
