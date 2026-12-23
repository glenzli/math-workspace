import type { DesktopBridge, DesktopModelPreference } from '../../desktop/bridge-contract';
import { distinctSeminarModels, inferSeminarMention, latestSeminarInput, newSeminar, recoverSeminarMessage, seminarAliases, seminarBudget, seminarCalls, seminarFamily,
    seminarInputCalls, seminarRecoverableOpenings, seminarSummary, seminarTimeline, seminarUsage, SeminarRunner, SEMINAR_DEFAULT_BUDGET, SEMINAR_INPUT_LIMIT, SEMINAR_MAX_BUDGET,
    type SeminarModel, type SeminarRecord, type SeminarMessage, type SeminarModelMessage, type SeminarRole, type SeminarSource, type SeminarSummary, type SeminarStatus } from '../../desktop/seminar';
import { DesktopModelPicker, effortLabel, formatSessionUsage, groupAgyModels, tr, type DesktopModel, type ProviderChoice } from './desktop-ai';
import { DesktopReadOnlyAgentLane } from './desktop-readonly-agent';
import { leanAiRequest, type LeanReviewContext } from './desktop-lean-review-job';
import { createReadingRenderer, renderReadingDocument } from './formal-renderer';
import { copyReaderText } from './reader-clipboard';
import { readerIcon, type ReaderIconName } from './reader-icons';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag); node.className = className; node.textContent = text; return node;
}
function iconButton(label: string, icon: ReaderIconName, action: () => void): HTMLButtonElement {
    const node = element('button', 'desktop-icon-button'); node.type = 'button'; node.title = label; node.setAttribute('aria-label', label);
    node.append(readerIcon(icon, 15)); node.addEventListener('click', action); return node;
}
function statusText(status: SeminarStatus): string {
    return ({ ready: tr('未开始', 'Ready'), running: tr('研讨中', 'In progress'), concluded: tr('已总结', 'Concluded'),
        'awaiting-user': tr('等你补充', 'Awaiting you'), budget: tr('已达调用上限', 'Call limit reached'), stopped: tr('已暂停', 'Paused'), failed: tr('需处理', 'Needs attention') })[status];
}
function modelName(model: SeminarModel): string { return [model.label, effortLabel(model.effort)].filter(Boolean).join(' '); }
function speakerRoleName(role: SeminarRole): string { return role === 'primary' ? tr('主模型', 'Lead') : tr('讨论模型', 'Peer'); }

// Monochrome marks from @lobehub/icons-static-svg 1.107.0 (public/model-logos/LICENSE.txt).
const seminarModelLogos = new Map([
    ['gpt', 'openai'], ['gemini', 'gemini'], ['claude', 'claude'], ['deepseek', 'deepseek'],
    ['qwen', 'qwen'], ['grok', 'grok'], ['kimi', 'kimi'], ['llama', 'meta'], ['mistral', 'mistral'],
    ['glm', 'zai'], ['minimax', 'minimax']
]);

function speakerAvatar(role: SeminarMessage['role'], model?: SeminarModel, compact = false): HTMLElement {
    const avatar = element('span', compact ? 'seminar-avatar is-compact' : 'seminar-avatar');
    avatar.dataset.role = role;
    avatar.setAttribute('aria-hidden', 'true');
    if (role === 'user') {
        avatar.append(readerIcon('user', 18));
        avatar.title = tr('我', 'You');
    } else {
        const family = model ? seminarFamily(model) : '';
        const logo = seminarModelLogos.get(family);
        if (logo) {
            const glyph = element('span', 'seminar-model-logo');
            const url = new URL(`model-logos/${logo}.svg`, document.baseURI);
            glyph.style.setProperty('--seminar-logo', `url("${url.href}")`);
            avatar.append(glyph);
        } else {
            avatar.textContent = Array.from(family).slice(0, 3).join('').toUpperCase() || 'AI';
        }
        avatar.title = model ? `${modelName(model)} · ${speakerRoleName(role)}` : speakerRoleName(role);
    }
    return avatar;
}
const roles = ['primary', 'auxiliary'] as const;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const shortTime = (time: string) => new Date(time).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

type Preference = Required<DesktopModelPreference>;
const primaryDefault: Preference = { runtime: 'codex', provider: '', model: 'gpt-6.2-sol', effort: 'max' };
const auxiliaryDefault: Preference = { runtime: 'agy', provider: 'agy', model: '', effort: 'high' };

/** One project page for durable, independently moderated mathematical seminars. */
export class DesktopSeminar {
    readonly element = element('section', 'desktop-seminar');
    private readonly sidebar = element('aside', 'seminar-sidebar');
    private readonly list = element('nav', 'seminar-list');
    private readonly listHeading = element('h2');
    private readonly newButton = iconButton('', 'plus', () => this.newSession());
    private readonly reload = iconButton('', 'reload', () => { void this.refreshList(true); });
    private readonly title = element('h1');
    private readonly status = element('span', 'seminar-status');
    private readonly roleLabels = { primary: element('span', 'seminar-role-label'), auxiliary: element('span', 'seminar-role-label') };
    private readonly copy = iconButton('', 'copy', () => { void this.copyConclusion(); });
    private readonly budget = element('input');
    private readonly budgetLabel = element('label', 'seminar-budget');
    private readonly budgetUsed = element('span', 'seminar-budget-used');
    private readonly usage = element('span', 'seminar-usage');
    private readonly feed = element('div', 'seminar-feed');
    private readonly transcript = element('div', 'seminar-transcript');
    private readonly message = element('p', 'seminar-notice');
    private readonly recovery = element('button', 'seminar-recovery');
    private readonly sourceDraft = element('div', 'seminar-source-draft');
    private readonly mentionControl = element('div', 'seminar-mention-control');
    private readonly mentionMenu = element('div', 'seminar-mention-menu');
    private readonly mentionButton = iconButton('', 'mention', () => this.toggleMention());
    private readonly mentionTag = element('button', 'seminar-mention-tag');
    private readonly composer = element('textarea');
    private readonly send = element('button', 'seminar-send');
    private readonly stop = iconButton('', 'stop', () => { this.runner?.stop(); this.render(); });
    private readonly pickers: Record<SeminarRole, DesktopModelPicker>;
    private readonly markdown = createReadingRenderer();
    private summaries: SeminarSummary[] = [];
    private unavailable = 0;
    private preference = { primary: { ...primaryDefault }, auxiliary: { ...auxiliaryDefault } };
    private providers: ProviderChoice[] = [];
    private catalogs?: Promise<void>;
    private root = '';
    private runner?: SeminarRunner;
    private record?: SeminarRecord;
    private requestedBudget = SEMINAR_DEFAULT_BUDGET;
    private source?: SeminarSource;
    private sourceKey = '';
    private recipient?: SeminarRole;
    private mentionRange?: { start: number; end: number };
    private mentionChoices: SeminarRole[] = [];
    private mentionIndex = 0;
    private error = '';
    private listError = '';
    private loadingRecord = false;
    private generation = 0;
    private timelineKey = '';
    private readonly renderedMessages = new Map<string, { text: string; language: string; html: string }>();

    constructor(private readonly bridge: DesktopBridge, private readonly hiddenThreads: Set<string>, private readonly context: () => LeanReviewContext | undefined,
        private readonly openSource: (path: string, line: number) => void) {
        const sidebarHeader = element('header', 'seminar-sidebar-header'); sidebarHeader.append(this.listHeading, this.reload, this.newButton);
        this.sidebar.append(sidebarHeader, this.list);
        this.pickers = Object.fromEntries(roles.map(role => [role, new DesktopModelPicker({
            browse: () => { void this.loadCatalogs(); }, refresh: () => { void this.loadCatalogs(true); },
            model: (runtime, provider, model) => {
                const choice = this.providers.find(candidate => candidate.runtime === runtime && candidate.id === provider)?.models?.find(candidate => candidate.model === model);
                if (!choice || this.record) return;
                this.preference[role] = { runtime, provider, model, effort: this.defaultEffort(choice) }; this.render();
            },
            effort: effort => { if (!this.record) { this.preference[role].effort = effort; this.render(); } },
            reset: () => { if (!this.record) { this.preference[role].effort = this.defaultEffort(this.selected(role)); this.render(); } }
        })])) as Record<SeminarRole, DesktopModelPicker>;
        const center = element('section', 'seminar-center'), header = element('header', 'seminar-header'), heading = element('div', 'seminar-heading');
        heading.append(this.title, this.status, this.copy);
        const settings = element('div', 'seminar-settings');
        for (const role of roles) {
            const group = element('div', 'seminar-model'); group.append(this.roleLabels[role], this.pickers[role].element); settings.append(group);
        }
        this.budget.type = 'number'; this.budget.min = '3'; this.budget.max = String(SEMINAR_MAX_BUDGET); this.budget.step = '1';
        this.budget.value = String(this.requestedBudget); this.budget.addEventListener('input', () => { this.requestedBudget = this.budget.valueAsNumber; this.renderControls(); });
        this.budgetLabel.append(this.budgetUsed, this.budget); settings.append(this.budgetLabel, this.usage);
        header.append(heading, settings);
        this.feed.append(this.transcript);
        this.message.setAttribute('aria-live', 'polite');
        const footer = element('footer', 'seminar-footer'), compose = element('div', 'seminar-composer'), actions = element('div', 'seminar-composer-actions');
        this.composer.rows = 3; this.composer.maxLength = SEMINAR_INPUT_LIMIT;
        this.composer.addEventListener('input', () => { this.detectMention(); this.renderControls(); });
        this.composer.addEventListener('keydown', event => {
            if (event.isComposing) return;
            if (!this.mentionMenu.hidden && ['ArrowDown', 'ArrowUp', 'Escape', 'Enter'].includes(event.key) && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                if (event.key === 'Escape') this.closeMention();
                else if (event.key === 'Enter') { const role = this.mentionChoices[this.mentionIndex]; if (role) this.selectMention(role); }
                else { this.mentionIndex = (this.mentionIndex + (event.key === 'ArrowDown' ? 1 : -1) + this.mentionChoices.length) % this.mentionChoices.length; this.renderMentionMenu(); }
                return;
            }
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); this.submit(); }
        });
        this.mentionTag.type = 'button'; this.mentionTag.addEventListener('click', () => this.clearMention());
        this.mentionMenu.hidden = true; this.mentionMenu.setAttribute('role', 'listbox');
        this.mentionButton.setAttribute('aria-haspopup', 'listbox'); this.mentionButton.setAttribute('aria-expanded', 'false');
        this.mentionControl.append(this.mentionButton, this.mentionTag, this.mentionMenu);
        document.addEventListener('pointerdown', event => { if (!this.mentionControl.contains(event.target as Node) && event.target !== this.composer) this.closeMention(); });
        this.send.type = 'button'; this.send.addEventListener('click', () => this.submit());
        this.recovery.type = 'button'; this.recovery.addEventListener('click', () => this.recover());
        const notice = element('div', 'seminar-notice-row'); notice.append(this.message, this.recovery);
        actions.append(this.mentionControl, this.stop, this.send); compose.append(this.sourceDraft, this.composer, actions); footer.append(notice, compose);
        center.append(header, this.feed, footer); this.element.append(this.sidebar, center);
        this.render();
    }

    get busy(): boolean { return !!this.runner?.busy; }

    bindProject(root: string): void {
        if (root === this.root) return;
        this.root = root; this.generation++; this.runner = undefined; this.record = undefined;
        this.summaries = []; this.unavailable = 0; this.providers = []; this.catalogs = undefined;
        this.error = this.listError = ''; this.loadingRecord = false; this.timelineKey = ''; this.renderedMessages.clear();
        this.composer.value = ''; this.source = undefined; this.recipient = undefined; this.closeMention(); this.requestedBudget = SEMINAR_DEFAULT_BUDGET; this.budget.value = String(this.requestedBudget);
        this.render();
    }

    mount(container: HTMLElement): void {
        container.append(this.element); this.render();
        if (!this.busy) void this.refreshList();
        if (!this.record) void this.loadCatalogs();
    }

    refreshLanguage(): void { this.timelineKey = ''; this.render(); }

    private selected(role: SeminarRole): DesktopModel | undefined {
        const preference = this.preference[role];
        return this.providers.find(item => item.runtime === preference.runtime && item.id === preference.provider)?.models?.find(item => item.model === preference.model);
    }

    private defaultEffort(model?: DesktopModel): string {
        if (model?.model === 'gpt-6.2-sol' && model.supportedReasoningEfforts?.some(item => item.reasoningEffort === 'max')) return 'max';
        return model?.defaultReasoningEffort || '';
    }

    private chosen(role: SeminarRole): SeminarModel | undefined {
        const preference = this.preference[role], selected = this.selected(role);
        if (!selected) return undefined;
        if (selected.supportedReasoningEfforts?.length && !selected.supportedReasoningEfforts.some(item => item.reasoningEffort === preference.effort)) return undefined;
        if (selected.variants && !selected.variants[preference.effort]) return undefined;
        return { runtime: preference.runtime, provider: preference.provider, model: selected.variants?.[preference.effort] || selected.model,
            effort: preference.effort, label: (selected.displayName || selected.model).replace(/^(GPT-\d+(?:\.\d+)*)-(Sol|Astra|Carbon)$/, '$1 $2') };
    }

    private async loadCatalogs(refresh = false): Promise<void> {
        const root = this.root;
        if (!root || this.record || this.catalogs) return;
        if (this.providers.length && !refresh) return;
        this.catalogs = (async () => {
            let response: any;
            try { response = await this.bridge.request('modelProvider/list'); } catch {}
            if (root !== this.root) return;
            const providers = Array.isArray(response?.data) && response.data.length ? response.data : [{ id: response?.defaultProviderId || '', name: 'Codex' }];
            const choices: ProviderChoice[] = providers.map(row => ({ runtime: 'codex', id: row.id || '', name: providers.length > 1 ? 'Codex · ' + (row.name || row.id) : 'Codex', loading: true }));
            choices.push({ runtime: 'agy', id: 'agy', name: 'Antigravity (AGY)', loading: true });
            this.providers = choices;
            const primary = this.preference.primary;
            if (primary.runtime === 'codex' && !primary.provider) primary.provider = response?.defaultProviderId || choices[0].id;
            this.render();
            await Promise.allSettled(choices.map(async choice => {
                try {
                    const catalog = choice.runtime === 'agy' ? await this.bridge.request('ai/agyModels') : await this.bridge.request('model/list', { limit: 100, includeHidden: false, ...(choice.id ? { modelProvider: choice.id } : {}) });
                    choice.models = choice.runtime === 'agy' ? groupAgyModels(Array.isArray(catalog) ? catalog : []) : Array.isArray(catalog?.data) ? catalog.data : [];
                } catch (error) { choice.error = errorText(error); }
                finally { choice.loading = false; if (root === this.root) this.render(); }
            }));
            if (root !== this.root) return;
            if (primary.runtime === 'codex' && primary.model === primaryDefault.model && !this.selected('primary')) {
                const provider = choices.find(item => item.runtime === 'codex' && item.models?.some(model => model.model === primary.model));
                if (provider) primary.provider = provider.id;
            }
            const auxiliary = this.preference.auxiliary;
            if (!auxiliary.model) {
                const gemini = choices.find(item => item.runtime === 'agy')?.models?.filter(model => /gemini/i.test(model.model + ' ' + model.displayName)) || [];
                const choice = gemini.find(model => /helium/i.test(model.model + ' ' + model.displayName)) || gemini[0];
                if (choice) this.preference.auxiliary = { runtime: 'agy', provider: 'agy', model: choice.model, effort: this.defaultEffort(choice) };
            }
        })().finally(() => { if (this.root === root) { this.catalogs = undefined; this.render(); } });
        this.render(); await this.catalogs;
    }

    private async refreshList(reloadCurrent = false): Promise<void> {
        const context = this.context(), generation = this.generation;
        if (!context || context.root !== this.root) return;
        try {
            const list = await leanAiRequest<{ seminars: SeminarSummary[]; unavailable: string[] }>(context, '/api/seminars');
            if (generation !== this.generation || this.busy) return;
            const current = this.record?.revision ? seminarSummary(this.record) : undefined;
            this.summaries = current && !list.seminars.some(item => item.id === current.id && item.updatedAt >= current.updatedAt)
                ? [current, ...list.seminars.filter(item => item.id !== current.id)] : list.seminars;
            this.unavailable = list.unavailable.length; this.listError = '';
            if (reloadCurrent && this.record) await this.open(this.record.id);
        } catch (error) { if (generation === this.generation) this.listError = errorText(error); }
        finally { if (generation === this.generation) this.renderList(); }
    }

    private async open(id: string): Promise<void> {
        const context = this.context(), generation = this.generation;
        if (this.busy || this.loadingRecord || !context || context.root !== this.root) return;
        this.loadingRecord = true; this.error = ''; this.render();
        try {
            const { record } = await leanAiRequest<{ record?: SeminarRecord }>(context, '/api/seminars?id=' + encodeURIComponent(id));
            if (generation !== this.generation) return;
            if (!record) throw new Error(tr('找不到这场研讨。', 'Seminar not found.'));
            this.record = record; this.runner = undefined; this.composer.value = ''; this.source = undefined; this.recipient = undefined; this.closeMention();
            this.requestedBudget = record.budget; this.budget.value = String(record.budget); this.timelineKey = '';
        } catch (error) { if (generation === this.generation) this.error = errorText(error); }
        finally { if (generation === this.generation) { this.loadingRecord = false; this.render(); this.feed.scrollTop = this.feed.scrollHeight; } }
    }

    private newSession(): void {
        if (this.busy || this.loadingRecord) return;
        this.record = undefined; this.runner = undefined; this.composer.value = ''; this.source = undefined; this.recipient = undefined; this.closeMention(); this.error = '';
        this.requestedBudget = SEMINAR_DEFAULT_BUDGET; this.budget.value = String(this.requestedBudget); this.timelineKey = '';
        this.renderedMessages.clear(); this.render(); void this.loadCatalogs(); this.composer.focus();
    }

    prepareSource(source: SeminarSource): void {
        if (!this.busy && this.record?.revision) this.newSession();
        this.source = source; this.error = ''; this.render(); this.composer.focus();
    }

    private effectiveInput(): { text: string; recipient?: SeminarRole } {
        const inferred = !this.recipient && this.record ? inferSeminarMention(this.composer.value, this.record.models) : undefined;
        return { text: (inferred?.text ?? this.composer.value).trim(), recipient: this.recipient || inferred?.recipient };
    }
    private detectMention(): void {
        if (!this.record?.revision) return;
        const end = this.composer.selectionStart ?? this.composer.value.length;
        const match = /(?:^|\s)@([^\s@]*)$/.exec(this.composer.value.slice(0, end));
        if (!match) { if (this.mentionRange) this.closeMention(); return; }
        const query = match[1].toLowerCase();
        const choices = roles.filter(role => seminarAliases(this.record!.models[role], role).some(alias => alias.toLowerCase().startsWith(query)));
        if (!choices.length) { this.closeMention(); return; }
        this.mentionRange = { start: end - match[1].length - 1, end };
        this.showMention(choices);
    }
    private toggleMention(): void {
        if (!this.record?.revision) return;
        if (!this.mentionMenu.hidden) { this.closeMention(); return; }
        this.mentionRange = undefined; this.showMention([...roles]);
    }
    private showMention(choices: SeminarRole[]): void {
        this.mentionChoices = choices; this.mentionIndex = 0; this.mentionMenu.hidden = false;
        this.mentionButton.setAttribute('aria-expanded', 'true'); this.renderMentionMenu();
    }
    private closeMention(): void {
        this.mentionMenu.hidden = true; this.mentionRange = undefined; this.mentionChoices = [];
        this.mentionButton.setAttribute('aria-expanded', 'false');
    }
    private renderMentionMenu(): void {
        if (!this.record) return;
        this.mentionMenu.setAttribute('aria-label', tr('指定参与者发言', 'Address a participant'));
        this.mentionMenu.replaceChildren(...this.mentionChoices.map((role, index) => {
            const item = element('button', 'seminar-mention-option'); item.type = 'button'; item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(index === this.mentionIndex));
            const model = this.record!.models[role];
            item.append(speakerAvatar(role, model, true), element('strong', '', '@' + modelName(model)), element('small', '', speakerRoleName(role)));
            item.addEventListener('click', () => this.selectMention(role)); return item;
        }));
    }
    private selectMention(role: SeminarRole): void {
        const range = this.mentionRange;
        if (range) this.composer.setRangeText('', range.start, range.end, 'end');
        this.recipient = role; this.closeMention(); this.renderControls(); this.composer.focus();
    }
    private clearMention(): void {
        if (!this.recipient && this.record) {
            const inferred = inferSeminarMention(this.composer.value, this.record.models);
            if (inferred) this.composer.value = inferred.text;
        }
        this.recipient = undefined; this.closeMention(); this.renderControls(); this.composer.focus();
    }

    private createRunner(context: LeanReviewContext, record: SeminarRecord): SeminarRunner {
        return new SeminarRunner(record, {
            claim: async id => { await this.bridge.request('conversation/claim', { id: 'seminar-' + id, reviewProject: context.root }); },
            release: async id => { await this.bridge.request('conversation/release', { id: 'seminar-' + id, reviewProject: context.root }); },
            load: async id => (await leanAiRequest<{ record?: SeminarRecord }>(context, '/api/seminars?id=' + encodeURIComponent(id))).record,
            save: next => leanAiRequest<SeminarRecord>(context, '/api/seminars', next),
            lane: model => new DesktopReadOnlyAgentLane(this.bridge, this.hiddenThreads, context.root, model, 'seminar'),
            changed: next => {
                if (this.root !== context.root || this.runner?.record.id !== next.id) return;
                this.record = next;
                if (next.revision) this.summaries = [seminarSummary(next), ...this.summaries.filter(item => item.id !== next.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
                this.render();
            }, id: () => crypto.randomUUID(), language: context.language
        });
    }

    private submit(): void {
        const context = this.context(), input = this.effectiveInput(), budget = this.requestedBudget, source = this.source;
        if (!context || context.root !== this.root || this.send.disabled) return;
        const text = input.text || (source ? tr('请围绕所选数学内容展开研讨。', 'Discuss the selected mathematical passage.') : '');
        if (!text) return;
        if (!this.runner) {
            const primary = this.record?.models.primary || this.chosen('primary'), auxiliary = this.record?.models.auxiliary || this.chosen('auxiliary');
            if (!primary || !auxiliary) return;
            const record = this.record || newSeminar(crypto.randomUUID(), { primary, auxiliary }, budget);
            this.runner = this.createRunner(context, record); this.record = record;
        }
        const runner = this.runner, generation = this.generation;
        const previousInputs = runner.record.messages.filter(item => item.role === 'user').length;
        const rawInput = this.composer.value, rememberedRecipient = this.recipient;
        this.error = ''; this.composer.value = ''; this.source = undefined; this.recipient = undefined; this.closeMention();
        const execution = runner.submit(text, budget, { recipient: input.recipient, source });
        this.render();
        void execution.catch(error => {
            if (this.runner !== runner || generation !== this.generation) return;
            this.error = errorText(error);
            if (!this.composer.value && runner.record.messages.filter(item => item.role === 'user').length === previousInputs) {
                this.composer.value = rawInput; this.source = source; this.recipient = rememberedRecipient;
            }
            if (!runner.record.revision) { this.runner = undefined; this.record = undefined; }
            this.render();
        });
    }

    private recover(): void {
        const context = this.context(), record = this.record;
        if (!context || !record || this.busy || this.recovery.disabled || !seminarRecoverableOpenings(record)) return;
        this.runner ||= this.createRunner(context, record);
        this.error = '';
        const runner = this.runner;
        const recovery = runner.recover(this.requestedBudget); this.render();
        void recovery.catch(error => { if (this.runner === runner) { this.error = errorText(error); this.render(); } });
    }

    private async copyConclusion(): Promise<void> {
        const record = this.record;
        if (!record) return;
        const conclusion = [...record.messages].reverse().find((item): item is SeminarModelMessage => item.role === 'primary' && item.decision?.action === 'conclude');
        const sourceLocations = record.messages.flatMap(item => item.role === 'user' && item.source ? [`${item.source.filePath}:${item.source.startLine}-${item.source.endLine}`] : []);
        const references = sourceLocations.length ? '\n\n' + tr('相关选区', 'Referenced passages') + '\n' + [...new Set(sourceLocations)].map(location => '- ' + location).join('\n') : '';
        const text = conclusion && record.status === 'concluded' ? `# ${record.title}\n\n${modelName(conclusion.model)} · ${new Date(conclusion.at).toLocaleString()}\n\n${conclusion.text}${references}`
            : `# ${record.title}\n\n` + seminarTimeline(record).filter(item => item.status === 'completed').map(item => `## ${item.role === 'user' ? tr('我', 'You') : modelName(item.model)}\n\n${item.text}`).join('\n\n') + references;
        if (await copyReaderText(text)) { this.copy.title = tr('已复制', 'Copied'); this.copy.setAttribute('aria-label', this.copy.title); }
    }

    private renderList(): void {
        this.listHeading.textContent = tr('研讨', 'Seminars');
        this.newButton.title = tr('新建研讨', 'New seminar'); this.newButton.setAttribute('aria-label', this.newButton.title);
        this.reload.title = tr('刷新研讨记录', 'Refresh seminars'); this.reload.setAttribute('aria-label', this.reload.title);
        this.newButton.disabled = this.busy || this.loadingRecord || !this.root; this.reload.disabled = this.busy || this.loadingRecord || !this.root;
        const rows: HTMLElement[] = this.summaries.map(record => {
            const row = element('button', 'seminar-list-row'); row.type = 'button'; row.disabled = this.busy || this.loadingRecord;
            row.classList.toggle('is-active', record.id === this.record?.id); row.setAttribute('aria-pressed', String(record.id === this.record?.id)); row.title = record.title;
            const meta = element('small', '', `${statusText(record.status)} · ${shortTime(record.updatedAt)}`);
            row.append(element('strong', '', record.title), meta); row.addEventListener('click', () => { void this.open(record.id); }); return row;
        });
        if (!this.record?.revision) {
            const fresh = element('div', 'seminar-list-row is-active'); fresh.append(element('strong', '', tr('新研讨', 'New seminar'))); rows.unshift(fresh);
        }
        this.list.replaceChildren(...rows);
        if (this.unavailable || this.listError) this.list.append(element('p', 'seminar-list-error', this.listError || tr(`${this.unavailable} 场研讨记录无法读取。`, `${this.unavailable} seminar records could not be loaded.`)));
    }

    private render(): void {
        this.renderList();
        const record = this.record;
        this.title.textContent = record?.title || tr('新研讨会', 'New seminar'); this.title.title = record?.title || '';
        this.status.textContent = record?.revision ? statusText(record.status) : '';
        if (record?.status === 'running' && !this.busy) this.status.title = tr('这场研讨可能正在另一个窗口运行。', 'This seminar may be active in another window.'); else this.status.title = '';
        this.copy.hidden = !record?.messages.some(message => message.role !== 'user' && message.status === 'completed');
        this.copy.title = record?.status === 'concluded' ? tr('复制结论', 'Copy conclusion') : tr('复制研讨记录', 'Copy discussion'); this.copy.setAttribute('aria-label', this.copy.title);
        for (const role of roles) {
            const preference = record?.models[role] || this.preference[role];
            const provider = this.providers.find(item => item.runtime === preference.runtime && item.id === preference.provider);
            this.roleLabels[role].replaceChildren(speakerAvatar(role, record?.models[role] || this.chosen(role), true), element('span', '', speakerRoleName(role)));
            this.pickers[role].update({ ...preference, providers: this.providers, models: record ? [{ model: preference.model, displayName: record.models[role].label }] : provider?.models || [],
                loading: !!this.catalogs || !!provider?.loading, disabled: !!record || !this.root, hasThread: false });
        }
        this.budget.setAttribute('aria-label', tr('累计模型调用上限', 'Maximum total model calls'));
        this.budget.min = String(Math.max(3, record ? seminarCalls(record) : 0));
        const tokens = record ? seminarUsage(record) : undefined;
        this.usage.hidden = !tokens?.reported;
        if (tokens?.reported) {
            const formatted = formatSessionUsage({ last: tokens.totals });
            this.usage.textContent = formatted.label;
            this.usage.title = `${tr('模型报告的累计 Token', 'Reported model tokens')} · ${tokens.reported}/${seminarCalls(record!)}\n${formatted.title}`;
        }
        this.renderTimeline(); this.renderControls();
    }

    private renderTimeline(): void {
        const record = this.record, language = this.context()?.language || 'zh';
        const key = JSON.stringify([record?.id, record?.revision || 0, language]);
        if (this.timelineKey === key) return;
        this.timelineKey = key;
        const bottom = this.feed.scrollHeight - this.feed.scrollTop - this.feed.clientHeight < 70;
        const previousScroll = this.feed.scrollTop;
        if (!record?.messages.length) {
            const empty = element('div', 'seminar-empty');
            empty.append(readerIcon('seminar', 30), element('h2', '', tr('从一个数学想法开始', 'Start with a mathematical idea')),
                element('p', '', tr('两种模型先独立分析。研讨中可随时发言，主模型继续推进，其他参与者完成当前推理后再加入。', 'Both models analyze independently. Intervene at any time; the lead can respond while the peer finishes its current work.')));
            this.transcript.replaceChildren(empty); return;
        }
        const nodes: HTMLElement[] = [];
        for (const item of seminarTimeline(record)) {
            if (item.role === 'user' && item.cycle > 1) nodes.push(element('div', 'seminar-cycle', tr(`第 ${item.cycle} 次输入`, `Input ${item.cycle}`)));
            nodes.push(this.renderMessage(item, language, latestSeminarInput(record)?.cycle || 1));
        }
        this.transcript.replaceChildren(...nodes);
        this.feed.scrollTop = bottom ? this.feed.scrollHeight : previousScroll;
    }

    private renderMessage(item: SeminarMessage, language: 'zh' | 'en', latestCycle: number): HTMLElement {
        const message = element('article', 'seminar-entry'); message.dataset.role = item.role;
        const content = element('div', 'seminar-entry-content');
        const header = element('header', 'seminar-entry-header'), name = item.role === 'user' ? tr('我', 'You') : modelName(item.model);
        const final = item.role !== 'user' && item.decision?.action === 'conclude' && this.record?.status === 'concluded' && item.cycle === latestCycle;
        const phase = item.role === 'user' ? item.recipient ? '@' + modelName(this.record!.models[item.recipient]) : item.cycle > 1 ? tr('介入', 'Intervention') : tr('议题', 'Topic')
            : item.phase === 'opening' ? tr('独立分析', 'Independent analysis') : item.phase === 'response' ? tr(`第 ${item.round} 轮回应`, `Reply ${item.round}`)
                : item.phase === 'direct' ? tr('指定发言', 'Addressed reply') : item.phase === 'intervention' ? tr('补充分析', 'Follow-up analysis')
                    : item.decision?.action === 'conclude' ? final ? tr('研讨结论', 'Conclusion') : tr('阶段判断', 'Provisional assessment')
                        : item.decision?.action === 'ask_user' ? tr('请求澄清', 'Clarification') : item.decision?.action === 'consult' ? tr(`第 ${item.round} 轮追问`, `Question ${item.round}`) : tr('研判', 'Assessment');
        message.dataset.phase = final ? 'conclusion' : item.role === 'user' ? 'user' : item.phase;
        header.append(element('strong', '', name));
        if (item.role !== 'user') header.append(element('span', 'seminar-entry-role', speakerRoleName(item.role)));
        header.append(element('span', 'seminar-entry-phase', phase));
        if (item.role !== 'user' && (item.cycle < latestCycle || item.respondsTo?.length > 1)) {
            const versions = item.respondsTo?.join(', ') || String(item.cycle);
            header.append(element('span', 'seminar-entry-phase', tr(`依据输入 ${versions}`, `Based on input ${versions}`)));
        }
        header.append(element('time', '', shortTime(item.role !== 'user' ? item.finishedAt || item.at : item.at)));
        content.append(header);
        message.append(speakerAvatar(item.role, item.role === 'user' ? undefined : item.model), content);
        if (item.status === 'pending') content.append(element('p', 'seminar-entry-pending', tr('正在思考…', 'Thinking…')));
        const recovered = item.role !== 'user' ? recoverSeminarMessage(item) : undefined;
        const display = recovered?.text || item.text;
        if (display) {
            if (item.status !== 'completed' && !recovered && /\{\s*"(?:message|handoff|action)"\s*:/.test(display)) content.append(element('pre', 'seminar-raw-response', display));
            else {
                const body = element('div', 'seminar-entry-text');
                let cached = this.renderedMessages.get(item.id);
                if (!cached || cached.text !== display || cached.language !== language) {
                    cached = { text: display, language, html: renderReadingDocument(this.markdown, display, { currentFilePath: '', labels: {}, pages: [], language }).html };
                    this.renderedMessages.set(item.id, cached);
                }
                body.innerHTML = cached.html; content.append(body);
            }
        }
        if (item.role === 'user' && item.source) content.append(this.sourceDetails(item.source, language, true));
        if (item.role !== 'user') {
            if (item.decision?.question) content.append(this.smallMath('seminar-question', item.decision.question, language));
            if (item.decision?.rationale) content.append(this.smallMath('seminar-rationale', item.decision.rationale, language));
            if (recovered) content.append(element('p', 'seminar-entry-pending', tr('原回复已识别，可直接恢复并继续研讨。', 'The original response can be recovered without another call.')));
            else if (item.status === 'failed' || item.status === 'cancelled') content.append(element('p', 'seminar-entry-pending', item.error || (item.status === 'cancelled' ? tr('已中断', 'Interrupted') : tr('模型响应失败', 'Model response failed'))));
        }
        return message;
    }

    private sourceDetails(source: SeminarSource, language: 'zh' | 'en', link: boolean): HTMLElement {
        const details = element('details', 'seminar-source-details'), summary = element('summary');
        summary.append(readerIcon('file', 14), element('span', '', `${source.filePath} · ${source.startLine}–${source.endLine}`));
        details.append(summary, this.smallMath('seminar-source-text', source.text, language));
        if (link) {
            const jump = element('button', 'desktop-text-button', tr('定位正文', 'Open source')); jump.type = 'button';
            jump.addEventListener('click', () => this.openSource(source.filePath, source.startLine)); details.append(jump);
        }
        return details;
    }

    private renderSourceDraft(): void {
        const source = this.source, language = this.context()?.language || 'zh', key = JSON.stringify([source, language]);
        if (this.sourceKey === key) return;
        this.sourceKey = key; this.sourceDraft.hidden = !source;
        this.sourceDraft.replaceChildren();
        if (!source) return;
        const remove = iconButton(tr('移除选区', 'Remove passage'), 'x', () => { this.source = undefined; this.renderControls(); });
        this.sourceDraft.append(this.sourceDetails(source, language, false), remove);
    }

    private smallMath(className: string, text: string, language: 'zh' | 'en'): HTMLElement {
        const body = element('div', className);
        body.innerHTML = renderReadingDocument(this.markdown, text, { currentFilePath: '', labels: {}, pages: [], language }).html;
        return body;
    }

    private renderControls(): void {
        const record = this.record, used = record ? seminarCalls(record) : 0, busy = this.busy;
        const primary = record?.models.primary || this.chosen('primary'), auxiliary = record?.models.auxiliary || this.chosen('auxiliary');
        const distinct = !!primary && !!auxiliary && distinctSeminarModels(primary, auxiliary), input = this.effectiveInput();
        const required = seminarInputCalls(busy && !this.runner?.intervening, input.recipient);
        const budgetFits = seminarBudget(this.requestedBudget, used) && this.requestedBudget - used >= required;
        const pendingBudget = record?.revision && this.requestedBudget !== record.budget;
        this.budgetUsed.textContent = pendingBudget ? `${tr('调用', 'Calls')} ${used} / ${record.budget} →` : `${tr('调用', 'Calls')} ${used} /`;
        this.budget.title = pendingBudget ? tr('新的累计上限将在下一次发言或恢复时生效。', 'The new total limit applies to the next input or recovery.')
            : tr('累计模型调用上限。新的独立分析至少需要 3 次，研讨中补充或指定发言至少需要 1 次。', 'Total model-call limit. Fresh independent analysis requires 3; an intervention or addressed reply requires 1.');
        this.send.disabled = !this.root || this.loadingRecord || !distinct || !budgetFits || !!this.runner?.intervening || (!input.text && !this.source);
        this.send.textContent = this.runner?.intervening ? tr('正在结束…', 'Finishing…') : input.recipient ? tr('请其发言', 'Ask participant')
            : busy ? tr('加入研讨', 'Send') : record?.revision ? tr('继续研讨', 'Continue') : tr('开始研讨', 'Start seminar');
        this.stop.hidden = !busy; this.stop.title = tr('暂停自动研讨', 'Pause seminar'); this.stop.setAttribute('aria-label', this.stop.title);
        this.mentionControl.hidden = !record?.revision;
        this.mentionButton.title = tr('指定参与者发言', 'Address a participant'); this.mentionButton.setAttribute('aria-label', this.mentionButton.title);
        this.mentionTag.hidden = !input.recipient;
        if (input.recipient && record) {
            this.mentionTag.replaceChildren(element('span', '', '@' + modelName(record.models[input.recipient])), readerIcon('x', 12));
            this.mentionTag.title = tr('取消指定发言', 'Clear addressed participant'); this.mentionTag.setAttribute('aria-label', this.mentionTag.title);
        }
        this.renderSourceDraft();
        this.composer.placeholder = this.source ? tr('围绕所选内容提出问题，或直接开始研讨…', 'Ask about the selected passage, or start directly…')
            : record?.revision ? tr('补充假设、纠正推导或 @ 参与者…', 'Add assumptions, correct an argument, or @ a participant…')
                : tr('提出一个数学想法、猜想或待讨论的问题…', 'Propose a mathematical idea, conjecture, or question…');
        this.composer.setAttribute('aria-label', tr('研讨输入', 'Seminar input'));
        const recoverable = record && !busy ? seminarRecoverableOpenings(record) : undefined;
        this.recovery.hidden = !recoverable; this.recovery.disabled = !recoverable || !seminarBudget(this.requestedBudget, used) || this.requestedBudget - used < 1;
        this.recovery.textContent = recoverable?.primary.rawResponse || recoverable?.auxiliary.rawResponse ? tr('恢复回复并继续', 'Recover and continue') : tr('从已有分析继续', 'Continue from existing analyses');
        let notice = this.error || (recoverable ? tr('已有两份独立分析，可直接继续调度，无需重新调用。', 'Both independent analyses are available. Continue without repeating them.') : record?.error || '');
        if (!notice && primary && auxiliary && !distinct) notice = tr('请选择不同模型系列（例如 GPT 和 Gemini）。', 'Choose different model families, such as GPT and Gemini.');
        else if (!notice && !distinct && this.catalogs) notice = tr('正在读取可用模型…', 'Loading available models…');
        else if (!notice && !distinct && !this.catalogs) notice = tr('请先选择两个可用的不同系列模型。', 'Select two available models from different families.');
        else if (!notice && !budgetFits) notice = required === 1 ? tr('至少需要 1 次剩余调用，可提高累计上限。', 'One remaining call is required. You may increase the total limit.')
            : tr('重新独立分析至少需要 3 次剩余调用。可提高累计上限。', 'Fresh independent analysis requires 3 remaining calls. You may increase the total limit.');
        else if (!notice && busy) notice = tr('主模型可以先处理你的补充，其他参与者会完成当前推理。', 'The lead can respond while the other participant finishes its current work.');
        else if (!notice && record?.status === 'budget') notice = tr('调用额度用完，已保留当前论证。', 'The call limit was reached. The current arguments are saved.');
        this.message.textContent = notice; this.message.hidden = !notice;
    }
}
