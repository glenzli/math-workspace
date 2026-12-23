import type { AgentRuntime, DesktopBridge, DesktopSessionUsage, SessionTokenCounts } from '../../desktop/bridge-contract';
import { readerIcon, type ReaderIconName } from './reader-icons';
import { readerPreferences } from './reader-preferences';

export interface DesktopModel {
    model: string;
    displayName?: string;
    isDefault?: boolean;
    supportedReasoningEfforts?: Array<{ reasoningEffort: string }>;
    defaultReasoningEffort?: string;
    variants?: Record<string, string>;
}

export interface ProviderChoice {
    runtime: AgentRuntime; id: string; name: string;
    models?: DesktopModel[]; loading?: boolean; error?: string;
}
interface PickerState {
    runtime: AgentRuntime; provider: string; model: string; effort: string;
    providers: ProviderChoice[]; models: DesktopModel[]; loading: boolean; disabled: boolean; hasThread: boolean;
}
interface PickerHost {
    browse(): void;
    model(runtime: AgentRuntime, provider: string, id: string): void;
    effort(value: string): void;
    refresh(): void;
    reset(): void;
}
interface QuotaBucket { title: string; remaining?: number; reset?: string; count?: string }
interface QuotaGroup { title: string; buckets: QuotaBucket[] }
interface RuntimeSettings { codexPath: string; agyPath: string; codexResolved: string; agyResolved: string; codexAvailable: boolean; agyAvailable: boolean }

const effortOrder = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export function tr(zh: string, en: string): string { return readerPreferences.snapshot().language === 'en' ? en : zh; }
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const result = document.createElement(tag); if (className) result.className = className; if (text) result.textContent = text; return result;
}
function button(label: string, action: () => void, className = 'desktop-ai-choice', icon?: ReaderIconName): HTMLButtonElement {
    const result = element('button', className); result.type = 'button'; result.title = label; result.setAttribute('aria-label', label);
    if (icon) result.append(readerIcon(icon, 14)); else result.textContent = label;
    result.addEventListener('click', action); return result;
}
function active(button: HTMLButtonElement, selected: boolean): void { button.classList.toggle('is-active', selected); button.setAttribute('aria-pressed', String(selected)); }

/** Model families retain the exact AGY executable model IDs returned by its CLI. */
export function groupAgyModels(rows: Array<{ id: string; name: string }>): DesktopModel[] {
    const families = new Map<string, DesktopModel>();
    for (const row of rows) {
        if (!row || typeof row.id !== 'string' || !row.id || typeof row.name !== 'string') continue;
        const suffix = /-(none|minimal|low|medium|high|xhigh|max|ultra)$/.exec(row.id);
        const family = suffix ? row.id.slice(0, -suffix[0].length) : row.id;
        if (!suffix) { families.set(family, { model: row.id, displayName: row.name }); continue; }
        let model = families.get(family);
        if (!model) { model = { model: family, displayName: row.name.replace(/\s*\((?:none|minimal|low|medium|high|xhigh|max|ultra)\)\s*$/i, ''), variants: {}, supportedReasoningEfforts: [] }; families.set(family, model); }
        model.variants ||= {};
        model.variants[suffix[1]] = row.id;
    }
    for (const model of families.values()) if (model.variants) {
        model.supportedReasoningEfforts = effortOrder.filter(value => value in model.variants!).map(reasoningEffort => ({ reasoningEffort }));
        model.defaultReasoningEffort = model.variants.high ? 'high' : model.variants.medium ? 'medium' : model.supportedReasoningEfforts[0]?.reasoningEffort;
    }
    return [...families.values()];
}

export function effortLabel(value: string): string {
    const labels: Record<string, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max', ultra: 'Ultra' };
    return labels[value] || value;
}

function modelName(value: string): string { return value.replace(/^(GPT-\d+(?:\.\d+)*)-(Sol|Astra|Carbon)$/, '$1 $2'); }

export class DesktopModelPicker {
    readonly element = element('div', 'desktop-model-picker');
    private readonly trigger = button('', () => this.toggle(), 'desktop-model-trigger');
    private readonly panel = element('section', 'desktop-ai-popover desktop-model-popover');
    private state?: PickerState;
    private showModels = false;
    private signature = '';

    constructor(private readonly host: PickerHost) {
        this.panel.hidden = true; this.panel.setAttribute('role', 'dialog');
        this.trigger.setAttribute('aria-haspopup', 'dialog'); this.trigger.setAttribute('aria-expanded', 'false');
        this.element.append(this.trigger, this.panel);
        document.addEventListener('pointerdown', event => { if (!this.panel.hidden && !this.element.contains(event.target as Node)) this.close(); });
        this.element.addEventListener('keydown', event => { if (event.key === 'Escape' && !this.panel.hidden) { event.preventDefault(); event.stopPropagation(); this.close(); this.trigger.focus(); } });
    }

    close(): void { this.panel.hidden = true; this.trigger.setAttribute('aria-expanded', 'false'); }
    private toggle(): void {
        if (!this.panel.hidden) { this.close(); return; }
        this.showModels = false; this.panel.hidden = false; this.trigger.setAttribute('aria-expanded', 'true'); this.renderPanel();
        this.panel.querySelector<HTMLElement>('.desktop-model-drilldown')?.focus({ preventScroll: true });
    }
    private chosenName(state: PickerState): string {
        const selected = state.models.find(model => model.model === state.model);
        return modelName(selected?.displayName || (state.model === 'gpt-6.2-sol' ? 'GPT-6.2 Sol' : state.model) || tr('选择模型', 'Choose model'));
    }

    update(state: PickerState): void {
        this.state = state;
        const displayed = this.chosenName(state), effort = state.effort ? effortLabel(state.effort) : '';
        this.trigger.title = `${state.runtime === 'agy' ? 'Antigravity (AGY)' : 'Codex'} · ${displayed}${effort ? ' · ' + effort : ''}`;
        this.trigger.setAttribute('aria-label', tr('选择模型与推理强度', 'Choose model and reasoning effort') + ' · ' + this.trigger.title);
        this.trigger.disabled = state.disabled;
        this.trigger.replaceChildren(element('span', 'desktop-model-current', displayed), ...(effort ? [element('span', 'desktop-model-effort', effort)] : []), readerIcon('chevron-down', 12));
        if (state.disabled) this.close();
        const signature = this.panelSignature(state);
        if (!this.panel.hidden && signature !== this.signature) this.renderPanel();
        else if (!this.panel.hidden && !this.showModels) this.updateEffort();
        this.signature = signature;
    }

    private panelSignature(state: PickerState): string {
        return JSON.stringify([this.showModels, state.runtime, state.provider, state.model, state.models, this.showModels ? state.providers : state.loading, state.disabled, state.hasThread, readerPreferences.snapshot().language]);
    }

    private openCatalog(): void {
        this.showModels = true; this.renderPanel(); this.host.browse();
        this.panel.querySelector<HTMLElement>('.desktop-ai-model-row.is-active')?.scrollIntoView({ block: 'nearest' });
    }

    private renderPanel(): void {
        const state = this.state; if (!state) return;
        this.signature = this.panelSignature(state);
        this.panel.setAttribute('aria-label', tr('模型与推理强度', 'Model and reasoning effort'));
        if (this.showModels) { this.renderCatalog(state); return; }
        const selected = state.models.find(model => model.model === state.model);
        const efforts = selected?.supportedReasoningEfforts?.map(item => item.reasoningEffort) || [];
        const head = element('div', 'desktop-model-summary');
        const refresh = button(tr('刷新模型', 'Refresh models'), () => this.host.refresh(), 'desktop-icon-button', 'reload'); refresh.disabled = state.loading;
        const names = element('div', 'desktop-model-names');
        const reasoning = element('strong', 'desktop-reasoning-label');
        const choose = button(tr('选择模型', 'Choose model'), () => this.openCatalog(), 'desktop-model-drilldown');
        choose.replaceChildren(element('span', '', this.chosenName(state)), readerIcon('chevron-right', 14));
        choose.title = this.chosenName(state);
        names.append(reasoning, choose);
        const reset = button(tr('重置推理强度', 'Reset reasoning effort'), () => this.host.reset(), 'desktop-icon-button', 'reset'); reset.disabled = !efforts.length;
        head.append(refresh, names, reset);
        this.panel.replaceChildren(head);
        if (efforts.length > 1) {
            const track = element('div', 'desktop-effort-track');
            const marks = element('div', 'desktop-effort-marks'); marks.setAttribute('aria-hidden', 'true');
            efforts.forEach(() => marks.append(element('span')));
            const input = element('input'); input.type = 'range'; input.min = '0'; input.max = String(efforts.length - 1); input.step = '1';
            input.setAttribute('aria-label', tr('推理强度', 'Reasoning effort'));
            input.addEventListener('input', () => { const choice = efforts[input.valueAsNumber]; if (choice) this.host.effort(choice); });
            track.append(marks, input); this.panel.append(track);
        } else if (efforts.length === 1) {
            const row = element('div', 'desktop-effort-choices');
            const item = button(effortLabel(efforts[0]), () => this.host.effort(efforts[0])); active(item, efforts[0] === state.effort); row.append(item); this.panel.append(row);
        }
        this.updateEffort();
    }

    private updateEffort(): void {
        const state = this.state; if (!state) return;
        const label = state.effort ? effortLabel(state.effort) : tr('默认', 'Default');
        const text = this.panel.querySelector<HTMLElement>('.desktop-reasoning-label'); if (text) text.textContent = label;
        const selected = state.models.find(model => model.model === state.model);
        const efforts = selected?.supportedReasoningEfforts?.map(item => item.reasoningEffort) || [];
        const input = this.panel.querySelector<HTMLInputElement>('input[type="range"]');
        if (!input || efforts.length < 2) return;
        const index = Math.max(0, efforts.indexOf(state.effort)); input.value = String(index); input.setAttribute('aria-valuetext', label);
        const track = input.parentElement!; track.style.setProperty('--desktop-effort-progress', `${100 * index / (efforts.length - 1)}%`);
        track.querySelectorAll<HTMLElement>('.desktop-effort-marks > span').forEach((mark, position) => { mark.dataset.passed = String(position <= index); });
    }

    private renderCatalog(state: PickerState): void {
        const head = element('header', 'desktop-model-list-heading');
        head.append(button(tr('返回推理强度', 'Back to reasoning effort'), () => { this.showModels = false; this.renderPanel(); }, 'desktop-icon-button', 'chevron-left'), element('strong', '', tr('选择模型', 'Choose model')));
        const refresh = button(tr('刷新模型', 'Refresh models'), () => this.host.refresh(), 'desktop-icon-button', 'reload'); refresh.disabled = state.providers.some(provider => provider.loading); head.append(refresh);
        const list = element('div', 'desktop-ai-model-list'); const previousScroll = this.panel.querySelector('.desktop-ai-model-list')?.scrollTop;
        for (const provider of state.providers) {
            const sameProvider = provider.runtime === state.runtime && provider.id === state.provider;
            const group = element('section', 'desktop-model-group');
            group.append(element('h4', 'desktop-model-group-label', provider.name + (state.hasThread && !sameProvider ? tr(' · 同一会话内切换', ' · Switch within conversation') : '')));
            for (const model of provider.models || []) {
                const selected = sameProvider && model.model === state.model;
                const item = button(modelName(model.displayName || model.model), () => {
                    this.showModels = false; this.host.model(provider.runtime, provider.id, model.model); this.renderPanel();
                    this.panel.querySelector<HTMLElement>('.desktop-model-drilldown')?.focus({ preventScroll: true });
                }, 'desktop-ai-model-row');
                const ids = Object.values(model.variants || {}).join(' · ') || model.model;
                item.title = ids + (state.hasThread && !sameProvider ? tr(' · 同一会话内切换', ' · Switch within conversation') : ''); active(item, selected);
                if (selected) item.append(readerIcon('check', 14)); group.append(item);
            }
            if (!provider.models?.length) { const note = element('p', 'desktop-model-empty', provider.loading ? tr('正在读取模型…', 'Loading models…') : tr('暂无可用模型', 'No available models')); if (provider.error) note.title = provider.error; group.append(note); }
            list.append(group);
        }
        this.panel.replaceChildren(head, list);
        if (previousScroll !== undefined) list.scrollTop = previousScroll;
    }
}

function fraction(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : undefined; }
function date(value: unknown, unix = false): string | undefined {
    const time = unix && typeof value === 'number' ? value * 1000 : value;
    if (typeof time !== 'number' && typeof time !== 'string') return undefined;
    const result = new Date(time); return Number.isNaN(result.getTime()) ? undefined : result.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function codexQuota(value: any): QuotaGroup[] {
    const buckets = value?.rateLimitsByLimitId && Object.values(value.rateLimitsByLimitId).some(Boolean)
        ? Object.values(value.rateLimitsByLimitId) : value?.rateLimits ? [value.rateLimits] : [];
    return buckets.map((limit: any): QuotaGroup => ({ title: limit?.limitName || limit?.limitId || 'Codex', buckets: [limit?.primary, limit?.secondary].filter(Boolean).map((window: any) => {
        const duration = window.windowDurationMins;
        const title = typeof duration !== 'number' ? tr('使用额度', 'Usage window') : duration % 1440 === 0 ? tr(`${duration / 1440} 天`, `${duration / 1440}d`) : duration % 60 === 0 ? tr(`${duration / 60} 小时`, `${duration / 60}h`) : tr(`${duration} 分钟`, `${duration} min`);
        return { title, remaining: typeof window.usedPercent === 'number' ? fraction(1 - window.usedPercent / 100) : undefined, reset: date(window.resetsAt, true) };
    }) })).filter(group => group.buckets.length > 0);
}
export function agyQuota(value: any): QuotaGroup[] {
    if (!Array.isArray(value)) return [];
    return value.map((group: any): QuotaGroup => ({ title: String(group?.name || 'AGY'), buckets: (Array.isArray(group?.buckets) ? group.buckets : []).map((bucket: any) => ({
        title: bucket.window === 'weekly' ? tr('每周', 'Weekly') : bucket.window === '5h' ? tr('5 小时', '5h') : String(bucket.name || bucket.window || ''),
        remaining: fraction(bucket.remaining_fraction), reset: date(bucket.reset_time),
        count: typeof bucket.remaining_count === 'number' ? `${bucket.remaining_count.toLocaleString()}${typeof bucket.limit_count === 'number' ? ' / ' + bucket.limit_count.toLocaleString() : ''}` : undefined
    })) })).filter(group => group.buckets.length > 0);
}

export class DesktopQuota {
    readonly element = element('div', 'desktop-quota');
    private readonly trigger = button('', () => this.toggle(), 'desktop-quota-trigger');
    private readonly panel = element('section', 'desktop-ai-popover desktop-quota-popover');
    private runtime: AgentRuntime = 'codex';
    private results: Partial<Record<AgentRuntime, QuotaGroup[]>> = {};
    private failures: Partial<Record<AgentRuntime, string>> = {};
    private loading = new Set<AgentRuntime>();
    private lastRefresh: Partial<Record<AgentRuntime, number>> = {};
    private generation = 0;

    constructor(private readonly bridge: DesktopBridge) {
        this.panel.hidden = true; this.panel.setAttribute('role', 'dialog'); this.trigger.setAttribute('aria-haspopup', 'dialog');
        this.element.append(this.trigger, this.panel);
        document.addEventListener('pointerdown', event => { if (!this.panel.hidden && !this.element.contains(event.target as Node)) this.close(); });
        this.element.addEventListener('keydown', event => { if (event.key === 'Escape' && !this.panel.hidden) { event.stopPropagation(); this.close(); this.trigger.focus(); } });
        this.render();
    }

    close(): void { this.panel.hidden = true; this.trigger.setAttribute('aria-expanded', 'false'); }
    reset(): void { this.generation++; this.results = {}; this.failures = {}; this.lastRefresh = {}; this.loading.clear(); this.close(); this.render(); }
    setRuntime(runtime: AgentRuntime, available: boolean): void {
        if (this.runtime !== runtime) { this.runtime = runtime; this.render(); }
        if (available && !this.lastRefresh[runtime] && !this.loading.has(runtime)) void this.read(runtime);
    }
    turnCompleted(runtime: AgentRuntime): void {
        if (Date.now() - (this.lastRefresh[runtime] || 0) > 15_000) void this.read(runtime);
    }
    private toggle(): void {
        if (!this.panel.hidden) { this.close(); return; }
        this.panel.hidden = false; this.trigger.setAttribute('aria-expanded', 'true'); this.render();
        for (const runtime of ['codex', 'agy'] as const) if (Date.now() - (this.lastRefresh[runtime] || 0) > 60_000) void this.read(runtime);
    }
    async refresh(): Promise<void> { await Promise.all([this.read('codex'), this.read('agy')]); }
    private async read(runtime: AgentRuntime): Promise<void> {
        if (this.loading.has(runtime)) return;
        const generation = this.generation; this.loading.add(runtime); this.render();
        try {
            const result = await this.bridge.request(runtime === 'codex' ? 'account/rateLimits/read' : 'ai/agyQuota');
            if (generation !== this.generation) return;
            this.results[runtime] = runtime === 'codex' ? codexQuota(result) : agyQuota(result); delete this.failures[runtime];
        } catch (error) {
            if (generation === this.generation) this.failures[runtime] = error instanceof Error ? error.message : String(error);
        } finally {
            if (generation === this.generation) { this.lastRefresh[runtime] = Date.now(); this.loading.delete(runtime); this.render(); }
        }
    }
    private render(): void {
        const known = (this.results[this.runtime] || []).flatMap(group => group.buckets).flatMap(bucket => bucket.remaining === undefined ? [] : [bucket.remaining]);
        const remaining = known.length ? Math.min(...known) : undefined;
        const gauge = element('span', 'desktop-quota-gauge');
        gauge.style.setProperty('--quota-progress', remaining === undefined ? '0%' : Math.round(remaining * 100) + '%'); gauge.classList.toggle('is-unknown', remaining === undefined);
        this.trigger.replaceChildren(gauge);
        const label = tr('额度', 'Quota') + (remaining === undefined ? '' : ` · ${Math.round(remaining * 100)}% ` + tr('最低剩余', 'lowest remaining'));
        this.trigger.title = label; this.trigger.setAttribute('aria-label', label);
        if (this.panel.hidden) return;
        const header = element('header', 'desktop-ai-popover-header'); header.append(element('strong', '', tr('模型额度', 'Model quotas')), button(tr('刷新额度', 'Refresh quotas'), () => { void this.refresh(); }, 'desktop-icon-button', 'reload'));
        const content = element('div', 'desktop-quota-content');
        for (const runtime of ['codex', 'agy'] as const) {
            const section = element('section', 'desktop-quota-section'); section.append(element('h4', '', runtime === 'codex' ? 'Codex' : 'AGY'));
            const groups = this.results[runtime];
            if (!groups?.length) section.append(element('p', 'desktop-ai-muted', this.loading.has(runtime) ? tr('正在读取…', 'Loading…') : tr('暂无额度信息', 'No quota reported')));
            for (const group of groups || []) {
                if (group.title !== 'Codex') section.append(element('div', 'desktop-quota-group-title', group.title));
                for (const bucket of group.buckets) {
                    const row = element('div', 'desktop-quota-row');
                    const label = element('div', 'desktop-quota-window'); label.append(element('span', '', bucket.title), element('strong', '', bucket.remaining === undefined ? (bucket.count || '—') : Math.round(bucket.remaining * 100) + '%'));
                    row.append(label);
                    if (bucket.remaining !== undefined) { const bar = element('div', 'desktop-quota-bar'), fill = element('span'); fill.style.width = bucket.remaining * 100 + '%'; bar.append(fill); row.append(bar); }
                    if (bucket.reset) row.append(element('div', 'desktop-quota-reset', tr('重置 ', 'Resets ') + bucket.reset));
                    section.append(row);
                }
            }
            if (this.failures[runtime]) { const message = element('p', 'desktop-ai-muted', tr('读取失败，点击刷新重试', 'Could not refresh. Try again.')); message.title = this.failures[runtime]!; section.append(message); }
            content.append(section);
        }
        this.panel.replaceChildren(header, content);
    }
}

export function codexUsage(value: any): DesktopSessionUsage | undefined {
    const counts = (tokens: any): SessionTokenCounts => {
        const result: SessionTokenCounts = {};
        for (const [key, field] of [['input', 'inputTokens'], ['output', 'outputTokens'], ['cached', 'cachedInputTokens'], ['reasoning', 'reasoningOutputTokens'], ['tokens', 'totalTokens']] as const) {
            if (typeof tokens?.[field] === 'number' && Number.isFinite(tokens[field])) result[key] = tokens[field];
        }
        return result;
    };
    const last = counts(value?.last), total = counts(value?.total);
    if (!Object.keys(last).length && !Object.keys(total).length) return undefined;
    return { last, ...(Object.keys(total).length ? { total } : {}), ...(typeof value?.modelContextWindow === 'number' ? { window: value.modelContextWindow, used: last.input } : {}) };
}

export function formatSessionUsage(usage: DesktopSessionUsage): { label: string; title: string } {
    const compact = (value: number) => value >= 1_000_000 ? (value / 1_000_000).toFixed(1) + 'm' : value >= 1000 ? (value / 1000).toFixed(1) + 'k' : String(value);
    const total = usage.total || usage.last;
    const label = [total.input === undefined ? '' : '↑ ' + compact(total.input), total.output === undefined ? '' : '↓ ' + compact(total.output)].filter(Boolean).join(' · ') || (total.tokens !== undefined ? compact(total.tokens) + ' tokens' : 'tokens');
    const detail = (counts: SessionTokenCounts) => ([['input', tr('输入', 'Input')], ['output', tr('输出', 'Output')], ['cached', tr('缓存命中', 'Cached read')], ['cachedWrite', tr('缓存写入', 'Cached write')], ['reasoning', tr('推理', 'Reasoning')], ['tokens', tr('Token 总数', 'Total tokens')]] as const).flatMap(([key, text]) => counts[key] === undefined ? [] : [`${text} ${counts[key]!.toLocaleString()}`]).join(' · ');
    const title = [usage.total ? tr('会话累计 ', 'Session total ') + detail(usage.total) : '', tr('最近一轮 ', 'Last turn ') + detail(usage.last), usage.window ? tr('上下文窗口 ', 'Context window ') + [usage.used?.toLocaleString(), usage.window.toLocaleString()].filter(Boolean).join(' / ') : ''].filter(Boolean).join('\n');
    return { label, title };
}

export async function openAiSettings(bridge: DesktopBridge, changed: () => void): Promise<void> {
    const existing = document.querySelector<HTMLDialogElement>('.desktop-ai-settings'); if (existing) { existing.focus(); return; }
    const dialog = element('dialog', 'desktop-settings desktop-ai-settings');
    const header = element('header'); header.append(element('h2', '', tr('AI 配置', 'AI settings')), button(tr('关闭', 'Close'), () => dialog.close(), 'desktop-icon-button', 'x'));
    const content = element('div', 'desktop-ai-settings-content'); content.append(element('p', 'desktop-ai-muted', tr('正在读取本机运行时…', 'Reading local runtimes…')));
    const footer = element('footer', 'desktop-ai-settings-footer'); const notice = element('p', 'desktop-ai-muted');
    dialog.append(header, content, notice, footer); document.body.append(dialog); dialog.addEventListener('close', () => dialog.remove(), { once: true }); dialog.showModal();
    try {
        const settings: RuntimeSettings = await bridge.request('ai/settings'); if (!dialog.open) return;
        const inputs: Record<string, HTMLInputElement> = {};
        content.replaceChildren();
        for (const [runtime, path, resolved, available] of [['Codex', settings.codexPath, settings.codexResolved, settings.codexAvailable], ['AGY', settings.agyPath, settings.agyResolved, settings.agyAvailable]] as const) {
            const section = element('section', 'desktop-ai-settings-runtime');
            const heading = element('div', 'desktop-ai-settings-runtime-header'); heading.append(element('strong', '', runtime), element('span', 'desktop-ai-runtime-status', available ? tr('已检测到', 'Detected') : tr('未检测到', 'Unavailable')));
            const label = element('label', '', tr('可执行文件', 'Executable')); const input = element('input'); input.type = 'text'; input.value = path || ''; input.placeholder = resolved || tr('自动检测', 'Automatic'); input.spellcheck = false; input.autocomplete = 'off'; label.append(input);
            inputs[runtime] = input;
            const details = element('div', 'desktop-ai-muted', runtime === 'Codex' ? tr('新会话默认 Sol 6.2 · max', 'New conversations default to Sol 6.2 · max') : tr('使用本机 agy login 的账户', 'Uses your local agy login account'));
            section.append(heading, label, details); content.append(section);
        }
        const save = button(tr('保存', 'Save'), () => { void (async () => {
            save.disabled = true; notice.textContent = '';
            try { await bridge.request('ai/settings/update', { codexPath: inputs.Codex.value.trim(), agyPath: inputs.AGY.value.trim() }); dialog.close(); changed(); }
            catch (error) { notice.textContent = error instanceof Error ? error.message : String(error); save.disabled = false; }
        })(); }, 'desktop-primary-button');
        footer.append(button(tr('取消', 'Cancel'), () => dialog.close(), 'desktop-text-button'), save);
    } catch (error) { content.replaceChildren(element('p', 'desktop-agent-error', error instanceof Error ? error.message : String(error))); }
}
