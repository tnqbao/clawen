import { t } from './i18n.js';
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
        case 'low': return t('Low', 'Thấp');
        case 'medium': return t('Medium', 'Vừa');
        case 'high': return t('High', 'Cao');
        case 'xhigh': return t('Extra high', 'Rất cao');
        case 'max': return t('Max', 'Tối đa');
        default: return t('Default', 'Mặc định');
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
        this.input.placeholder = t('Search models…', 'Tìm model…');
        this.input.setAttribute('aria-label', t('Search models', 'Tìm model'));
        this.choices.setAttribute('role', 'group');
        this.choices.setAttribute('aria-label', t('Models', 'Model'));
        this.effort.setAttribute('role', 'group');
        const effortTitle = t('Reasoning effort', 'Mức suy luận');
        this.effort.setAttribute('aria-label', effortTitle);
        const effortHeader = create('div', 'model-effort-header');
        effortHeader.append(create('strong', 'model-section-label', effortTitle), this.effortCurrent);
        this.effortSlider.type = 'range';
        this.effortSlider.min = '0';
        this.effortSlider.step = '1';
        this.effortSlider.setAttribute('aria-label', effortTitle);
        const effortEnds = create('div', 'model-effort-ends');
        effortEnds.append(create('span', '', t('Default', 'Mặc định')), this.effortLast);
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
        const selected = model?.label || state.model || t('Default model', 'Model mặc định');
        const name = selected + (state.effort ? ' · ' + effortLabel(state.effort) : '');
        this.summary.title = (state.provider?.name || '') + ' · ' + name;
        this.summary.setAttribute('aria-label', t('Select model', 'Chọn model') + ': ' + this.summary.title);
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
        this.heading.replaceChildren(create('strong', '', state.provider?.name || t('Model', 'Model')), create('span', '', t('Chat model', 'Model hội thoại')));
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
        const defaultLabel = t('Provider default', 'Mặc định provider');
        if (match(defaultLabel)) buttons.push(choice(modelAction.model, '', defaultLabel, !state.model, disabled));
        for (const model of models) {
            if (!match(model.label + ' ' + model.id)) continue;
            const button = choice(modelAction.model, model.id, model.label, state.model === model.id, disabled);
            button.title = model.id;
            if (model.availability === 'unknown') {
                button.append(create('small', 'model-choice-source', t('Access unverified', 'Chưa xác minh quyền')));
            }
            buttons.push(button);
        }

        if (!buttons.length) buttons.push(create('p', 'pane-options-empty', t('No matching models.', 'Không tìm thấy model phù hợp.')));
        this.choices.replaceChildren(...buttons);

        let note = '';
        if (!available) note = t('CLI unavailable. Check Provider settings.', 'CLI chưa khả dụng. Kiểm tra Cài đặt provider.');
        else if (state.locked) note = t('This session has started. New chats can use different model settings.', 'Phiên đã bắt đầu. Tạo chat mới để đổi model.');
        else if (state.busy) note = t('Wait until the current request finishes.', 'Chờ yêu cầu hiện tại hoàn tất.');
        else if (state.loading) note = t('Checking the local model catalog…', 'Đang kiểm tra danh mục model trên máy…');
        else if (state.unavailable) note = t('Could not check the model catalog. The saved setting is unchanged.', 'Không kiểm tra được danh mục model. Giữ nguyên cài đặt đã lưu.');
        else if (state.model && !models.some(model => model.id === state.model)) note = t('Saved model is not in the current catalog. Select another or use the default.', 'Model đã lưu không có trong danh mục hiện tại. Chọn model khác hoặc mặc định.');
        else if (state.capabilities?.source === 'local-cache') note = t('Local CLI catalog · actual account access is not verified.', 'Danh mục CLI trên máy · chưa xác minh quyền tài khoản.');
        else if (state.capabilities?.source === 'documented') note = t('Documented CLI models · actual account access is not verified.', 'Model được CLI công bố · chưa xác minh quyền tài khoản.');
        else note = t('No verified model list. The CLI chooses its default.', 'Chưa có danh mục model đã xác minh. CLI tự chọn mặc định.');
        this.note.textContent = note;
        if (state.locked && !state.teamManaged) {
            const button = create('button', 'model-new-chat', t('New chat to change model', 'Chat mới để đổi model')) as HTMLButtonElement;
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
            ? t('Default', 'Mặc định') + ' · ' + effortLabel(model.defaultEffort)
            : t('Default', 'Mặc định');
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
