import type { AgentRuntime, DesktopBridge, DesktopModelPreference } from '../../desktop/bridge-contract';
import { AI_REVIEW_SCOPES, aiReviewModelKey, aiReviewQueueStatus, latestAiReviewChecks, type AiReviewCheck, type AiReviewDetail, type AiReviewMode,
    type AiReviewModel, type AiReviewOverview, type AiReviewProfileSummary, type AiReviewRun, type AiReviewScope } from '../../lean/lean-ai-review';
import type { LeanReviewQueueItem, LeanReviewResponse } from '../../lean/lean-review';
import { DesktopModelPicker, effortLabel, formatSessionUsage, groupAgyModels, tr, type DesktopModel, type ProviderChoice } from './desktop-ai';
import { DesktopLeanReviewJob, leanAiRequest, type LeanReviewContext } from './desktop-lean-review-job';
import { readerIcon } from './reader-icons';
import { createReadingRenderer, renderReadingDocument } from './formal-renderer';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className; node.textContent = text; return node;
}
function button(label: string, action: () => void, className = 'lean-ai-button'): HTMLButtonElement {
    const node = element('button', className, label); node.type = 'button'; node.addEventListener('click', action); return node;
}
const scopeName = (scope: AiReviewScope) => ({
    statement: tr('陈述与假设', 'Statement & assumptions'), proof: tr('证明与依赖', 'Proof & dependencies'), trust: tr('公理与构建', 'Axioms & build')
})[scope];
const resultName = (outcome?: AiReviewCheck['outcome']) => outcome === 'aligned' ? tr('一致', 'Aligned') :
    outcome === 'difference' ? tr('有差异', 'Differences') : outcome === 'uncertain' ? tr('待确认', 'Uncertain') : tr('待审阅', 'Unreviewed');
const modelName = (model: AiReviewModel) => model.label + (model.effort ? ' ' + effortLabel(model.effort) : '');
const runtimeName = (runtime: AgentRuntime) => runtime === 'agy' ? 'AGY' : 'Codex';
const stamp = (value: string) => new Date(value).toLocaleString();

interface Host {
    context(): LeanReviewContext | undefined;
    preferenceChanged(preference: DesktopModelPreference): void;
    openReference(file: string, line?: number): void;
}

/** Project review has its own model and history, shared by the detail and queue. */
export class DesktopLeanAiReview {
    readonly element = element('section', 'lean-ai-panel');
    readonly evidenceMount = element('div', 'lean-ai-evidence-mount');
    private readonly header = element('header', 'lean-ai-header');
    private readonly content = element('div', 'lean-ai-content');
    private readonly progress = element('div', 'lean-ai-progress');
    private readonly picker: DesktopModelPicker;
    private readonly markdown = createReadingRenderer();
    private preference: Required<DesktopModelPreference> = { runtime: 'codex', provider: '', model: 'gpt-6.2-sol', effort: 'max' };
    private providers: ProviderChoice[] = [];
    private providerRequest?: Promise<void>;
    private root = '';
    private object?: LeanReviewResponse;
    private detail?: AiReviewDetail;
    private detailAbort?: AbortController;
    private detailError = '';
    private loadedKey = '';
    private readonly summaries = new Map<string, AiReviewOverview>();
    private queueModels: AiReviewModel[] = [];
    private readonly listeners = new Set<() => void>();
    private job?: DesktopLeanReviewJob;
    private historyLimit = 5;
    private historyOpen = false;
    private reportOpen = false;
    private selected = new Set<string>();
    revision = 0;

    constructor(private readonly bridge: DesktopBridge, private readonly hiddenThreads: Set<string>, private readonly host: Host) {
        this.picker = new DesktopModelPicker({
            browse: () => { void this.loadCatalogs(true); },
            model: (runtime, provider, model) => {
                const entry = this.providers.find(item => item.runtime === runtime && item.id === provider)?.models?.find(item => item.model === model);
                if (!entry) return;
                this.preference = { runtime, provider, model, effort: this.defaultEffort(entry) };
                this.rememberModel();
            },
            effort: effort => { this.preference.effort = effort; this.rememberModel(); },
            refresh: () => { void this.loadCatalogs(true, true); },
            reset: () => { this.preference.effort = this.defaultEffort(this.chosenModel()); this.rememberModel(); }
        });
        this.element.append(this.header, this.evidenceMount, this.progress, this.content);
        this.progress.setAttribute('aria-live', 'polite');
        this.render();
    }

    get busy(): boolean { return !!this.job && this.job.progress.stage !== 'done'; }
    subscribe(listener: () => void): void { this.listeners.add(listener); }

    initialize(preference?: DesktopModelPreference): void {
        if (preference?.model) this.preference = { runtime: preference.runtime || 'codex', provider: preference.provider || '',
            model: preference.model, effort: preference.effort || (preference.model === 'gpt-6.2-sol' ? 'max' : '') };
        this.render();
    }

    bindProject(root: string): void {
        if (this.root === root) return;
        this.root = root;
        this.selected.clear(); this.summaries.clear(); this.object = undefined; this.detail = undefined; this.detailAbort?.abort();
        this.queueModels = [];
        this.evidenceMount.replaceChildren();
        this.loadedKey = ''; this.detailError = ''; this.job = undefined; this.providers = []; this.providerRequest = undefined;
        this.historyOpen = false; this.historyLimit = 5; this.reportOpen = false;
        this.render();
    }

    private changed(): void {
        this.revision++; this.render();
        for (const listener of this.listeners) listener();
    }

    private rememberModel(): void {
        this.host.preferenceChanged({ ...this.preference }); this.changed();
    }

    private chosenModel(): DesktopModel | undefined {
        return this.providers.find(item => item.runtime === this.preference.runtime && item.id === this.preference.provider)?.models?.find(model => model.model === this.preference.model);
    }

    private defaultEffort(model?: DesktopModel): string {
        if (model?.model === 'gpt-6.2-sol' && model.supportedReasoningEfforts?.some(item => item.reasoningEffort === 'max')) return 'max';
        return model?.defaultReasoningEffort || '';
    }

    private model(): AiReviewModel | undefined {
        const chosen = this.chosenModel();
        if (!chosen) return undefined;
        const { runtime, provider, model, effort } = this.preference;
        if (chosen.supportedReasoningEfforts?.length && !chosen.supportedReasoningEfforts.some(item => item.reasoningEffort === effort)) return undefined;
        if (chosen.variants && !chosen.variants[effort]) return undefined;
        return { runtime, provider, model: chosen.variants?.[effort] || model, effort,
            label: (chosen.displayName || model).replace(/^(GPT-\d+(?:\.\d+)*)-(Sol|Astra|Carbon)$/, '$1 $2') };
    }

    private async loadCatalogs(all = false, refresh = false): Promise<void> {
        const root = this.root;
        if (!root) return;
        if (!this.providers.length || refresh) {
            if (!this.providerRequest) {
                this.providerRequest = (async () => {
                    let result: any;
                    try { result = await this.bridge.request('modelProvider/list'); } catch {}
                    if (this.root !== root) return;
                    const rows = Array.isArray(result?.data) && result.data.length ? result.data : [{ id: result?.defaultProviderId || '', name: 'Codex' }];
                    this.providers = rows.map(row => ({ runtime: 'codex', id: row.id || '', name: rows.length > 1 ? 'Codex · ' + (row.name || row.id) : 'Codex' }));
                    this.providers.push({ runtime: 'agy', id: 'agy', name: 'Antigravity (AGY)' });
                    if (this.preference.runtime === 'agy') this.preference.provider = 'agy';
                    else if (!this.preference.provider) this.preference.provider = result?.defaultProviderId || this.providers[0].id;
                    else if (!this.providers.some(item => item.runtime === 'codex' && item.id === this.preference.provider)) {
                        this.providers.push({ runtime: 'codex', id: this.preference.provider, name: 'Codex · ' + this.preference.provider });
                    }
                })().finally(() => { if (this.root === root) this.providerRequest = undefined; });
            }
            await this.providerRequest;
        }
        if (this.root !== root) return;
        const choices = this.providers.filter(item => all || item.runtime === this.preference.runtime && item.id === this.preference.provider);
        await Promise.allSettled(choices.map(async item => {
            if (item.loading || item.models && !refresh) return;
            item.loading = true; item.error = undefined; this.renderPicker();
            try {
                const response = item.runtime === 'agy' ? await this.bridge.request('ai/agyModels') :
                    await this.bridge.request('model/list', { limit: 100, includeHidden: false, ...(item.id ? { modelProvider: item.id } : {}) });
                item.models = item.runtime === 'agy' ? groupAgyModels(Array.isArray(response) ? response : []) : Array.isArray(response?.data) ? response.data : [];
            } catch (error) { item.error = String(error); }
            finally { item.loading = false; if (this.root === root) this.changed(); }
        }));
    }

    private renderPicker(): void {
        const { runtime, provider, model, effort } = this.preference;
        const choice = this.providers.find(item => item.runtime === runtime && item.id === provider);
        this.picker.update({ runtime, provider, model, effort, providers: this.providers, models: choice?.models || [],
            loading: !choice || !!choice.loading, disabled: this.busy || !this.root, hasThread: false });
    }

    showObject(payload?: LeanReviewResponse): void {
        const key = payload ? payload.projectToken + ':' + payload.id + ':' + payload.evidence.fingerprint : '';
        if (key === this.loadedKey) return;
        if (payload?.id !== this.object?.id) { this.historyLimit = 5; this.historyOpen = false; this.reportOpen = false; this.detail = undefined; }
        this.object = payload; this.loadedKey = key; this.detailError = ''; this.detailAbort?.abort();
        this.render();
        if (payload) { void this.reloadDetail(); if (!this.providers.length) void this.loadCatalogs(); }
    }

    ensureCatalog(): void { if (this.root && !this.providers.length) void this.loadCatalogs(); }

    async reloadDetail(): Promise<void> {
        const context = this.host.context(), id = this.object?.id;
        if (!context || !id || context.projectId !== this.object?.projectToken) return;
        this.detailAbort?.abort(); const abort = this.detailAbort = new AbortController();
        try {
            const detail = await leanAiRequest<AiReviewDetail>(context, '/api/lean-ai-review?id=' + encodeURIComponent(id), undefined, abort.signal);
            if (abort.signal.aborted || this.object?.id !== id) return;
            this.detailError = ''; this.detail = detail; this.render();
        } catch (error) {
            if (!abort.signal.aborted) { this.detailError = String(error); this.render(); }
        }
    }

    queueUpdated(): void { if (!this.busy) this.summaries.clear(); }

    private summary(overview?: AiReviewOverview): AiReviewProfileSummary | undefined {
        const model = this.model();
        return model && overview?.profiles.find(profile => aiReviewModelKey(profile.model) === aiReviewModelKey(model));
    }

    private status(profile?: AiReviewProfileSummary): string {
        if (!profile || profile.freshness === 'unreviewed') {
            if (profile?.lastAttempt?.status === 'failed') return tr('待审 · 上次失败', 'Pending · Failed');
            if (profile?.lastAttempt?.status === 'cancelled') return tr('待审 · 已取消', 'Pending · Cancelled');
            return tr('待审阅', 'Unreviewed');
        }
        return profile.freshness === 'stale' ? tr('需复审', 'Needs re-review') : resultName(profile.outcome);
    }

    private overview(item: LeanReviewQueueItem): AiReviewOverview | undefined {
        return this.summaries.get(item.id) || item.aiReview;
    }

    matches(item: LeanReviewQueueItem, filter: string): boolean {
        if (!item.anchored) return false;
        if (item.aiReviewError) return filter === 'ai-issues';
        const { overall, selected } = aiReviewQueueStatus(this.overview(item), this.model());
        if (filter === 'ai-needed') return overall.freshness !== 'current';
        if (filter === 'ai-stale') return overall.freshness === 'stale';
        if (filter === 'ai-current') return overall.freshness === 'current';
        if (filter === 'ai-issues') return overall.disagreement || overall.outcome === 'difference' || overall.outcome === 'uncertain';
        if (filter === 'ai-model-needed') return !!selected && selected.freshness !== 'current';
        if (filter === 'ai-model-stale') return selected?.freshness === 'stale';
        if (filter === 'ai-model-current') return selected?.freshness === 'current';
        if (filter === 'ai-model-issues') {
            const outcome = selected?.currentOutcome ?? (selected?.freshness === 'current' ? selected.outcome : undefined);
            return outcome === 'difference' || outcome === 'uncertain';
        }
        return false;
    }

    queueSummary(items: LeanReviewQueueItem[]): HTMLElement {
        const area = element('div', 'lean-ai-queue-counts');
        const model = this.model();
        const known = new Map<string, AiReviewModel>();
        const anchored = items.filter(item => item.anchored && !item.aiReviewError);
        for (const item of anchored) for (const profile of this.overview(item)?.profiles || []) known.set(aiReviewModelKey(profile.model), profile.model);
        if (model && !known.has(aiReviewModelKey(model))) known.set(aiReviewModelKey(model), model);
        this.queueModels = [...known.values()];
        const overallCounts = { unreviewed: 0, stale: 0, current: 0 };
        const modelCounts = new Map([...known.keys()].map(key => [key, { ...overallCounts }]));
        for (const item of anchored) {
            const { overall, profiles } = aiReviewQueueStatus(this.overview(item), model, this.queueModels);
            overallCounts[overall.freshness]++;
            for (const profile of profiles) modelCounts.get(aiReviewModelKey(profile.model))![profile.freshness]++;
        }
        const unreadable = items.filter(item => item.anchored && !!item.aiReviewError).length;
        const countsText = (counts: typeof overallCounts) =>
            tr('待审 ', 'Pending ') + counts.unreviewed + ' · ' + tr('需复审 ', 'Changed ') + counts.stale + ' · ' + tr('已审 ', 'Reviewed ') + counts.current;
        const stats = (label: string, text: string, current = false) => {
            const line = element('div', 'lean-ai-queue-stat' + (current ? ' is-current-model' : ''));
            const name = element('span', 'lean-ai-queue-stat-name', label); name.title = current ? tr('当前模型 ', 'Selected model ') + label : label;
            line.append(name, element('span', 'lean-ai-queue-stat-values', text));
            return line;
        };
        area.append(stats(tr('整体', 'Overall'), countsText(overallCounts)));
        for (const [key, entry] of known) {
            const line = stats(modelName(entry), countsText(modelCounts.get(key)!), !!model && aiReviewModelKey(model) === key);
            line.title = [runtimeName(entry.runtime), entry.provider, entry.model, entry.effort].filter(Boolean).join(' · ');
            area.append(line);
        }
        if (!model) area.append(stats(tr('当前模型', 'Selected model'),
            !this.providers.length || this.providers.some(item => item.loading) ? tr('模型加载中', 'Loading model') : tr('模型未就绪', 'Model unavailable'), true));
        if (unreadable) area.append(element('span', 'lean-ai-warning', tr('历史读取失败 ', 'History unavailable ') + unreadable));
        return area;
    }

    queueStatus(item: LeanReviewQueueItem): HTMLElement {
        const section = element('div', 'lean-ai-queue-status');
        if (item.aiReviewError) {
            const error = element('span', 'lean-ai-queue-tag', tr('历史读取失败', 'History unavailable'));
            error.dataset.state = 'uncertain'; error.title = item.aiReviewError; section.append(error); return section;
        }
        const model = this.model(), { overall, profiles, selected } = aiReviewQueueStatus(this.overview(item), model, this.queueModels);
        const active = this.busy && this.job!.progress.activeIds.includes(item.id);
        const total = element('div', 'lean-ai-queue-overall');
        const freshness = element('span', 'lean-ai-queue-tag', overall.freshness === 'current' ? tr('已审阅', 'Reviewed') :
            overall.freshness === 'stale' ? tr('需复审', 'Needs re-review') : tr('待审阅', 'Unreviewed'));
        freshness.dataset.state = overall.freshness === 'current' ? 'aligned' : overall.freshness === 'stale' ? 'stale' : 'pending';
        total.append(freshness);
        if (overall.disagreement || overall.outcome === 'difference' || overall.outcome === 'uncertain' || overall.freshness === 'current' && overall.outcome) {
            const result = element('span', 'lean-ai-queue-tag', '· ' + (overall.disagreement ? tr('模型分歧', 'Disagreement') : resultName(overall.outcome)));
            result.dataset.state = overall.disagreement ? 'difference' : overall.outcome || 'pending';
            total.append(result);
        }
        total.title = [
            tr('对象当前覆盖 ', 'Current object coverage ') + (AI_REVIEW_SCOPES.length - overall.pendingScopes.length) + '/' + AI_REVIEW_SCOPES.length,
            tr('已审模型 ', 'Reviewing models ') + overall.reviewedModels,
            tr('完整当前模型 ', 'Fully current models ') + overall.currentModels,
            ...(overall.pendingScopes.length && overall.reviewedModels ? [tr('待复审范围 ', 'Pending scopes ') + overall.pendingScopes.map(scopeName).join(' / ')] : [])
        ].join(' · ');
        section.append(total);
        for (const profile of profiles) {
            const isSelected = profile === selected, running = isSelected && active;
            const row = element('div', 'lean-ai-queue-model' + (isSelected ? ' is-selected' : ''));
            if (isSelected) row.setAttribute('aria-current', 'true');
            const name = element('span', 'lean-ai-queue-model-name', modelName(profile.model));
            const status = element('span', 'lean-ai-queue-tag', this.status(profile) + (running ? ' · ' + tr('运行中', 'Running') : ''));
            status.dataset.state = profile.freshness === 'stale' ? 'stale' :
                profile.freshness === 'unreviewed' ? profile.lastAttempt?.status === 'failed' ? 'uncertain' : 'pending' : profile.outcome || 'pending';
            row.title = [
                ...(isSelected ? [tr('当前模型', 'Selected model')] : []),
                modelName(profile.model), runtimeName(profile.model.runtime), profile.model.provider, profile.model.model, this.status(profile),
                ...(profile.reviewedAt ? [stamp(profile.reviewedAt)] : []),
                ...(profile.pendingScopes.length ? [tr('待审范围 ', 'Pending scopes ') + profile.pendingScopes.map(scopeName).join(' / ')] : []),
                ...(profile.lastAttempt?.status === 'failed' ? [tr('最近尝试失败 ', 'Last attempt failed ') + stamp(profile.lastAttempt.finishedAt)] : []),
                ...(profile.lastAttempt?.status === 'cancelled' ? [tr('最近尝试已取消 ', 'Last attempt cancelled ') + stamp(profile.lastAttempt.finishedAt)] : [])
            ].filter(Boolean).join(' · ');
            row.append(name, status); section.append(row);
        }
        return section;
    }

    queueCheckbox(item: LeanReviewQueueItem): HTMLInputElement {
        const check = element('input', 'lean-ai-select-object'); check.type = 'checkbox'; check.checked = this.selected.has(item.id);
        check.disabled = this.busy || !item.anchored; check.setAttribute('aria-label', tr('选中审阅 ', 'Select for review ') + (item.display || item.title || item.id));
        check.dataset.leanFocus = 'ai-select-' + item.id;
        check.addEventListener('change', () => { if (check.checked) this.selected.add(item.id); else this.selected.delete(item.id); this.changed(); });
        return check;
    }

    queueControls(items: LeanReviewQueueItem[]): HTMLElement {
        const area = element('div', 'lean-ai-queue-controls'), selectable = items.filter(item => item.anchored);
        const label = element('label', 'lean-ai-select-all'), check = element('input'); check.type = 'checkbox'; check.dataset.leanFocus = 'ai-select-all';
        const count = selectable.filter(item => this.selected.has(item.id)).length;
        check.checked = !!selectable.length && count === selectable.length; check.indeterminate = count > 0 && count < selectable.length;
        check.disabled = this.busy || !selectable.length;
        check.addEventListener('change', () => { for (const item of selectable) { if (check.checked) this.selected.add(item.id); else this.selected.delete(item.id); } this.changed(); });
        label.append(check, document.createTextNode(tr('全选筛选结果', 'Select filtered') + ' · ' + this.selected.size));
        const clear = button(tr('清除', 'Clear'), () => { this.selected.clear(); this.changed(); }, 'lean-ai-quiet');
        clear.disabled = this.busy || !this.selected.size;
        const selection = element('div', 'lean-ai-queue-selection'); selection.append(label, clear); area.append(selection);
        const actions = element('div', 'lean-ai-queue-actions');
        for (const [mode, title] of [['incremental', tr('批量复审', 'Batch re-review')], ['full', tr('批量审阅', 'Batch review')]] as const) {
            const control = button(title, () => { void this.start([...this.selected], mode); });
            control.title = mode === 'incremental' ? tr('仅审阅当前模型尚未覆盖或已变化的部分', 'Review only new or changed scopes') : tr('完整审阅选中的数学对象', 'Review all scopes of selected objects');
            control.disabled = this.busy || !this.selected.size || !this.model(); actions.append(control);
        }
        area.append(actions);
        if (this.job) area.append(element('span', 'lean-ai-queue-progress', this.progressText()));
        return area;
    }

    private async start(ids: string[], mode: AiReviewMode): Promise<void> {
        const context = this.host.context(), model = this.model();
        if (this.busy || !context || !model || !ids.length || context.root !== this.root) return;
        const job = new DesktopLeanReviewJob(this.bridge, this.hiddenThreads, context, model, mode, [...new Set(ids)], () => this.changed(), detail => {
            this.summaries.set(detail.id, detail.overview);
            if (this.object?.id === detail.id) {
                this.detailAbort?.abort(); this.detail = detail; this.detailError = '';
            }
        });
        this.job = job; this.changed(); await job.run(); this.changed();
    }

    private progressText(): string {
        const p = this.job!.progress;
        const done = p.completed + p.skipped + p.failed + p.cancelled;
        const stage = { preparing: tr('准备证据', 'Preparing'), evidence: tr('更新 Lean 证据', 'Refreshing Lean'), reviewing: tr('AI 审阅中', 'AI reviewing'),
            saving: tr('保存审阅', 'Saving'), done: tr('已结束', 'Finished') }[p.stage];
        return stage + ' · ' + done + '/' + p.total + ' · ' + tr('完成 ', 'Reviewed ') + p.completed +
            (p.skipped ? ' · ' + tr('跳过 ', 'Skipped ') + p.skipped : '') + (p.failed ? ' · ' + tr('失败 ', 'Failed ') + p.failed : '') +
            (p.cancelled ? ' · ' + tr('取消 ', 'Cancelled ') + p.cancelled : '');
    }

    private renderProgress(): void {
        this.progress.hidden = !this.job;
        if (!this.job) return;
        const state = element('div', 'lean-ai-progress-text', this.progressText());
        const p = this.job.progress, meter = element('progress'); meter.max = p.total;
        meter.value = p.completed + p.skipped + p.failed + p.cancelled;
        const dismiss = button(this.busy ? this.job.cancelling ? tr('正在取消', 'Cancelling') : tr('取消', 'Cancel') : tr('关闭', 'Dismiss'), () => {
            if (this.busy) this.job?.cancel(); else { this.job = undefined; this.changed(); }
        }, 'lean-ai-quiet');
        dismiss.disabled = this.busy && this.job.cancelling;
        this.progress.replaceChildren(state, meter, dismiss);
        if (p.error) this.progress.append(element('p', 'lean-ai-error', p.error));
    }

    private checkNode(check: AiReviewCheck, stale = false): HTMLElement {
        const section = element('div', 'lean-ai-check');
        const title = element('div', 'lean-ai-check-title');
        title.append(element('strong', '', scopeName(check.scope)), element('span', 'lean-ai-tag', resultName(check.outcome)));
        title.lastElementChild.setAttribute('data-state', check.outcome);
        if (stale) title.append(element('span', 'lean-ai-tag', tr('版本已变更', 'Changed version')));
        if (check.limited) title.append(element('span', 'lean-ai-tag', tr('材料有限', 'Limited evidence')));
        section.append(title, this.reportText(check.summary));
        for (const finding of check.findings) {
            const item = element('div', 'lean-ai-finding');
            const kind = finding.severity === 'major' ? tr('重要', 'Major') : finding.severity === 'minor' ? tr('次要', 'Minor') : tr('疑问', 'Question');
            item.append(element('strong', '', kind + ' · ' + finding.title), this.reportText(finding.note));
            if (finding.referenceIncomplete) item.append(element('p', 'lean-ai-warning', tr('部分证据引用未能对应本次材料，需核实。', 'Some references could not be matched to the supplied evidence.')));
            const refs = element('div', 'lean-ai-references');
            for (const ref of finding.references) {
                if (!stale && ref.filePath && !ref.filePath.endsWith('.lean')) refs.append(button(ref.label, () => this.host.openReference(ref.filePath!, ref.startLine), 'lean-ai-reference'));
                else refs.append(element('span', '', ref.label));
            }
            if (refs.childElementCount) item.append(refs);
            section.append(item);
        }
        return section;
    }

    private reportText(text: string): HTMLElement {
        const body = element('div', 'lean-ai-report-text');
        body.innerHTML = renderReadingDocument(this.markdown, text, {
            currentFilePath: this.object?.formal.filePath || '', labels: {}, pages: [], language: this.host.context()?.language || 'zh'
        }).html;
        return body;
    }

    private historyRow(run: AiReviewRun): HTMLElement {
        const row = element('details', 'lean-ai-history-row'), summary = element('summary');
        const title = element('strong', '', modelName(run.model));
        title.title = [runtimeName(run.model.runtime), run.model.provider, run.model.model].join(' · ');
        const outcome = run.status === 'completed' ? run.checks.some(check => check.outcome === 'difference') ? 'difference' :
            run.checks.some(check => check.outcome === 'uncertain') ? 'uncertain' : 'aligned' : undefined;
        const fingerprints = this.detail?.scopeFingerprints;
        const changed = (scope: AiReviewScope) => !fingerprints || run.fingerprints[scope] !== fingerprints[scope];
        summary.append(title, element('span', 'lean-ai-tag', run.status === 'completed' ? resultName(outcome) : run.status === 'failed' ? tr('失败', 'Failed') : tr('已取消', 'Cancelled')),
            element('time', '', stamp(run.finishedAt)));
        if (run.scopes.some(changed)) {
            const tag = element('span', 'lean-ai-tag', tr('材料已变化', 'Changed material')); tag.dataset.state = 'stale'; summary.append(tag);
        }
        if (outcome) summary.children[1].setAttribute('data-state', outcome);
        const metadata = element('div', 'lean-ai-history-meta', [runtimeName(run.model.runtime), run.mode === 'full' ? tr('完整审阅', 'Full review') : tr('增量复审', 'Incremental'),
            run.scopes.map(scopeName).join(' / '), run.evidenceFingerprint.slice(0, 12)].join(' · '));
        if (run.batchUsage) {
            const usage = formatSessionUsage(run.batchUsage), tag = element('span', 'lean-ai-tag', (run.batchSize && run.batchSize > 1 ? tr('批次 ', 'Batch ') : '') + usage.label);
            tag.title = usage.title; metadata.append(tag);
        }
        row.append(summary, metadata);
        if (run.error) row.append(element('p', 'lean-ai-error', run.error));
        for (const check of run.checks) row.append(this.checkNode(check, changed(check.scope)));
        return row;
    }

    private render(): void {
        this.renderPicker(); this.renderProgress();
        if (!this.header.firstChild) {
            const title = element('h3', 'lean-ai-heading'); title.append(readerIcon('check', 15), element('span'));
            this.header.append(title, this.picker.element, element('div', 'lean-ai-object-actions'));
        }
        this.header.querySelector('.lean-ai-heading span').textContent = tr('AI 审阅', 'AI review');
        const actions = this.header.querySelector('.lean-ai-object-actions'), detail = this.detail, model = this.model(), profile = this.summary(detail?.overview);
        const anchored = !!this.object?.evidence.declarations.length;
        const hasReview = profile && profile.freshness !== 'unreviewed';
        const review = button(hasReview ? tr('增量复审', 'Incremental review') : tr('一键审阅', 'Review now'),
            () => { if (this.object) void this.start([this.object.id], hasReview ? 'incremental' : 'full'); }, 'lean-ai-button is-primary');
        const full = button(tr('完整审阅', 'Full review'), () => { if (this.object) void this.start([this.object.id], 'full'); });
        review.disabled = full.disabled = this.busy || !anchored || !model;
        actions.replaceChildren(review, full);
        const children: HTMLElement[] = [];
        if (!model && this.root && this.providers.every(item => !item.loading)) {
            const choice = this.providers.find(item => item.runtime === this.preference.runtime && item.id === this.preference.provider);
            if (this.providers.length) children.push(element('p', 'lean-ai-muted', choice?.error ? tr('模型目录读取失败，请在模型选择器中刷新。', 'Cannot read model catalog. Refresh in the picker.') :
                tr('请选择可用的模型与推理强度。', 'Select an available model and reasoning effort.')));
        }
        if (this.detailError) children.push(element('p', 'lean-ai-error', this.detailError), button(tr('重新读取', 'Retry'), () => { void this.reloadDetail(); }));
        if (!this.object || !anchored) children.push(element('p', 'lean-ai-muted', tr('选择有 Lean 锚点的数学对象开始审阅。', 'Select a mathematical object with a Lean anchor.')));
        else if (detail) {
            const profiles = element('div', 'lean-ai-profiles');
            for (const entry of detail.overview.profiles) {
                const card = element('div', 'lean-ai-profile');
                card.classList.toggle('is-selected', !!model && aiReviewModelKey(entry.model) === aiReviewModelKey(model));
                const name = element('strong', '', modelName(entry.model)); name.title = runtimeName(entry.model.runtime) + ' · ' + entry.model.model;
                const tag = element('span', 'lean-ai-tag', this.status(entry)); tag.dataset.state = entry.freshness === 'stale' ? 'stale' : entry.outcome || 'pending';
                const metadata = element('span', 'lean-ai-muted', (entry.reviewedAt ? new Date(entry.reviewedAt).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '') +
                    (entry.findings ? ' · ' + entry.findings + tr(' 项发现', ' findings') : ''));
                if (entry.reviewedAt) metadata.title = stamp(entry.reviewedAt);
                card.append(name, tag, metadata);
                profiles.append(card);
            }
            if (profiles.childElementCount) children.push(profiles);
            if (detail.overview.disagreement) children.push(element('p', 'lean-ai-warning', tr('不同模型的当前审阅结论存在分歧。', 'Current reviews from different models disagree.')));
            const row = element('div', 'lean-ai-overview');
            const scopes = element('div', 'lean-ai-scopes');
            const latest = model ? latestAiReviewChecks(detail.record, model) : new Map();
            for (const scope of AI_REVIEW_SCOPES) {
                const check = latest.get(scope)?.check, stale = !!check && !!profile?.pendingScopes.includes(scope);
                const chip = element('span', 'lean-ai-scope', scopeName(scope) + ' · ' + (stale ? tr('需复审', 'Changed') : resultName(check?.outcome)));
                chip.dataset.state = stale ? 'stale' : check?.outcome || 'pending'; scopes.append(chip);
            }
            row.append(scopes);
            const controls = element('div', 'lean-ai-inspector-actions'), runs = detail.record?.runs || [];
            if (latest.size) {
                const inspect = button(tr('审阅详情', 'Review details') + (profile?.findings ? ' ' + profile.findings : ''), () => {
                    this.reportOpen = !this.reportOpen; this.historyOpen = false; this.render();
                }, 'lean-ai-quiet lean-ai-disclosure');
                inspect.setAttribute('aria-expanded', String(this.reportOpen)); controls.append(inspect);
            }
            if (runs.length) {
                const history = button(tr('历史', 'History') + ' ' + runs.length, () => {
                    this.historyOpen = !this.historyOpen; this.reportOpen = false; this.render();
                }, 'lean-ai-quiet lean-ai-disclosure');
                history.setAttribute('aria-expanded', String(this.historyOpen)); controls.append(history);
            }
            row.append(controls); children.push(row);
            if (this.reportOpen && latest.size) {
                const report = element('div', 'lean-ai-latest');
                for (const scope of AI_REVIEW_SCOPES) {
                    const check = latest.get(scope)?.check;
                    if (check) report.append(this.checkNode(check, !!profile?.pendingScopes.includes(scope)));
                }
                children.push(report);
            }
            if (this.historyOpen && runs.length) {
                const history = element('div', 'lean-ai-history');
                for (const run of [...runs].reverse().slice(0, this.historyLimit)) history.append(this.historyRow(run));
                if (runs.length > this.historyLimit) history.append(button(tr('更多审阅记录', 'More review records'), () => { this.historyLimit += 20; this.render(); }, 'lean-ai-quiet'));
                children.push(history);
            }
        } else if (!this.detailError) children.push(element('p', 'lean-ai-muted', tr('正在读取模型审阅记录…', 'Loading review history…')));
        this.content.replaceChildren(...children);
    }
}
