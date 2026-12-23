import type { AgentEvent, AgentRuntime, DesktopBridge, DesktopSessionLayout, DesktopSessionTab, DesktopSessionUsage, RpcId, SessionTokenCounts } from '../../desktop/bridge-contract';
import { createReadingRenderer, renderReadingDocument, type ReaderPage } from './formal-renderer';
import { readerIcon, type ReaderIconName } from './reader-icons';
import { readerPreferences } from './reader-preferences';
import type { ReaderReferenceContent } from './reader-references';
import { DesktopSessionNavigation, normalizeSessionUsage } from './desktop-sessions';
import { DesktopModelPicker, DesktopQuota, codexUsage, formatSessionUsage, groupAgyModels, openAiSettings, type DesktopModel, type ProviderChoice } from './desktop-ai';
import { archiveItems, buildConversationHandoff, conversationLane, type ConversationExchange, type ConversationHandoff, type ConversationLane, type LogicalConversation } from '../../desktop/conversation';
import { DesktopConversations } from './desktop-conversations';

export interface AgentProject {
    root: string;
    id?: string;
    name: string;
    path?: string;
    pages: ReaderPage[];
}

interface AgentHost {
    sessionsChanged(layout: DesktopSessionLayout): void;
    openSource(path: string, line?: number, anchor?: string): void;
    activityChanged(active: boolean, approvals: number): void;
}

interface AgentPanelOptions {
    temporary?: boolean;
    temporaryThreads?: Set<string>;
    ownedThreads?: Set<string>;
    closeTemporary?(): void;
}

interface SharedTurn {
    anchor: string;
    lane: ConversationLane;
    id: string;
    model: string;
    effort: string;
    firstItem: number;
    input: any[];
    handoff?: string;
    context: ConversationHandoff;
    finished?: ConversationExchange;
    saving?: Promise<void>;
}

interface Conversation {
    entries: Map<string, any>;
    order: string[];
    nextCursor?: string;
    historyLoaded: boolean;
    attached: boolean;
    turnId?: string;
    busy: boolean;
    completedTurns: Set<string>;
    error?: string;
    lastDocument?: string;
    usage?: DesktopSessionUsage;
    unsubscribing?: Promise<void>;
}

interface Draft {
    text: string;
    references: ReaderReferenceContent[];
}

const DEFAULT_MODEL = 'gpt-6.2-sol';
const DEFAULT_REASONING_EFFORT = 'max';
function sessionRuntime(id?: string): AgentRuntime { return id?.startsWith('agy:') ? 'agy' : 'codex'; }

function tr(zh: string, en: string): string { return readerPreferences.snapshot().language === 'en' ? en : zh; }
function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text) result.textContent = text;
    return result;
}
function iconButton(icon: ReaderIconName, title: string, action: () => void): HTMLButtonElement {
    const result = node('button', 'desktop-icon-button'); result.type = 'button';
    result.title = title; result.setAttribute('aria-label', title); result.append(readerIcon(icon)); result.addEventListener('click', action);
    return result;
}
function option(value: string, label: string): HTMLOptionElement {
    const result = node('option', '', label); result.value = value; return result;
}
function conversation(): Conversation {
    return { entries: new Map(), order: [], historyLoaded: false, attached: false, busy: false, completedTurns: new Set() };
}
function threadTitle(thread: any): string {
    return String(thread?.name || thread?.preview || thread?.title || thread?.id || '').replace(/\s+/g, ' ').slice(0, 90);
}
function messageText(item: any): string {
    if (typeof item?.text === 'string') return item.text;
    if (Array.isArray(item?.content)) return item.content.filter((part: any) => part?.type === 'text').map((part: any) => part.text).join('\n\n');
    return '';
}
function concise(value: unknown, limit = 12000): string {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2);
    return text.length > limit ? text.slice(0, limit) + '\n…' : text;
}

/** Session state and interactive native agent events owned by the desktop conversation dock. */
export class DesktopAgentPanel {
    readonly element = node('aside', 'desktop-agent');
    private readonly status = node('span', 'desktop-agent-status');
    private readonly navigation: DesktopSessionNavigation;
    private readonly picker: DesktopModelPicker;
    private readonly quota: DesktopQuota;
    private readonly messages = node('div', 'desktop-messages');
    private readonly approvals = node('div', 'desktop-approvals');
    private readonly referenceList = node('div', 'desktop-reference-list');
    private readonly contextLabel = node('span', 'desktop-current-context');
    private readonly tokenUsage = node('span', 'desktop-token-usage');
    private readonly editor = node('textarea', 'desktop-agent-input');
    private readonly sendButton = node('button', 'desktop-send');
    private readonly stopButton = iconButton('stop', tr('中断会话', 'Interrupt turn'), () => { void this.interrupt(); });
    private readonly loginButton = node('button', 'desktop-text-button', tr('登录', 'Sign in'));
    private readonly notice = node('div', 'desktop-agent-notice');
    private readonly earlier = node('button', 'desktop-text-button desktop-earlier', tr('更早的记录', 'Earlier messages'));
    private readonly markdown = createReadingRenderer();
    private readonly shared: DesktopConversations;
    private readonly sharedTurns = new Map<string, SharedTurn>();
    private readonly sharedLimits = new Map<string, number>();
    private project?: AgentProject;
    private generation = 0;
    private activeTab?: DesktopSessionTab;
    private threads: any[] = [];
    private models: DesktopModel[] = [];
    private providers: any[] = [];
    private runtime: AgentRuntime = 'codex';
    private agyConnected = false;
    private readonly catalogs = new Map<string, DesktopModel[]>();
    private readonly catalogJobs = new Map<string, Promise<DesktopModel[]>>();
    private readonly catalogErrors = new Map<string, string>();
    private provider = '';
    private model = '';
    private effort = '';
    private connected = false;
    private transitioning = false;
    private sending = new Set<string>();
    private accountReady = false;
    private refs: ReaderReferenceContent[] = [];
    private drafts = new Map<string, Draft>();
    private conversations = new Map<string, Conversation>();
    private requests = new Map<RpcId, Extract<AgentEvent, { kind: 'request' }>>();
    private frame = 0;
    private historyPending = new Set<string>();
    private renderedMarkdown = new Map<string, { text: string; language: string; path: string; html: string }>();
    private threadResults: string[] = [];
    private threadQuery = '';
    private nextThreadCursor?: string;
    private threadLoading = false;
    private threadListRequest = 0;
    private defaultProvider = '';
    private tabNotices = new Map<string, string>();
    private modelLoading = false;
    private modelRequest = 0;

    private get currentThread(): string | undefined { return this.activeTab?.threadId; }
    private get currentNativeThread(): string | undefined {
        const anchor = this.currentThread;
        if (!anchor) return;
        const record = this.shared.summaries.get(anchor);
        return record ? conversationLane(record, this.runtime, this.provider)?.id : anchor;
    }

    constructor(private readonly bridge: DesktopBridge, private readonly host: AgentHost, private readonly options: AgentPanelOptions = {}) {
        this.shared = new DesktopConversations(bridge, !!options.temporary);
        this.navigation = new DesktopSessionNavigation({
            select: tab => this.selectTab(tab),
            changed: layout => this.host.sessionsChanged(layout),
            canClose: tab => this.canCloseTab(tab),
            closed: tab => this.tabClosed(tab),
            search: query => { void this.loadThreads(query); },
            more: () => { void this.loadThreads(this.threadQuery, true); },
            fork: () => { void this.fork(); }
        });
        this.picker = new DesktopModelPicker({
            browse: () => { void this.browseModels(); },
            model: (runtime, provider, model) => this.chooseModel(runtime, provider, model),
            effort: effort => { this.effort = effort; this.rememberModel(); this.updateComposer(); },
            refresh: () => { void this.browseModels(true); },
            reset: () => { this.effort = ''; this.renderEfforts(); this.rememberModel(); this.updateComposer(); }
        });
        this.quota = new DesktopQuota(bridge);
        this.build();
        bridge.onAgentEvent(event => this.handleEvent(event));
        void bridge.pendingRequests().then(events => { for (const event of events) this.handleEvent(event); }).catch(() => {});
        readerPreferences.subscribe(() => { this.updateLocale(); this.renderMessages(); });
    }

    private build(): void {
        const header = node('header', 'desktop-agent-header');
        const heading = node('div', 'desktop-agent-heading');
        heading.append(readerIcon('quote', 17), node('strong', '', this.options.temporary ? tr('临时讨论', 'Temporary discussion') : tr('会话', 'Conversation')), this.status);
        const actions = node('div', 'desktop-agent-actions');
        actions.append(this.loginButton);
        if (this.options.temporary) {
            actions.append(iconButton('x', tr('结束临时讨论', 'End temporary discussion'), () => this.options.closeTemporary?.()));
        } else actions.append(iconButton('history', tr('项目会话管理', 'Project conversations'), () => this.navigation.toggleLibrary()),
            iconButton('settings', tr('AI 配置', 'AI settings'), () => this.showAiSettings()),
            iconButton('reload', tr('刷新会话', 'Refresh sessions'), () => { void this.refresh(); }));
        header.append(heading, actions);
        this.loginButton.type = 'button'; this.loginButton.addEventListener('click', () => { void this.login(); });
        this.earlier.type = 'button'; this.earlier.addEventListener('click', () => { if (this.currentThread) void this.loadSessionHistory(this.currentThread, true); });
        const composer = node('div', 'desktop-composer');
        this.editor.rows = 2; this.editor.setAttribute('aria-label', tr('会话输入', 'Conversation input'));
        this.editor.addEventListener('input', () => { this.storeDraft(); this.resizeEditor(); this.updateComposer(); });
        this.messages.addEventListener('scroll', () => { if (this.activeTab && this.currentThread && (this.shared.record(this.currentThread) || this.conversations.get(this.currentThread)?.historyLoaded)) this.activeTab.scroll = this.messages.scrollTop; }, { passive: true });
        this.editor.addEventListener('keydown', event => {
            if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && (event.metaKey || event.ctrlKey || !event.shiftKey)) {
                event.preventDefault(); void this.send();
            }
        });
        this.sendButton.type = 'button'; this.sendButton.addEventListener('click', () => { void this.send(); });
        const footer = node('div', 'desktop-composer-footer');
        footer.append(this.quota.element, this.picker.element, this.stopButton, this.sendButton);
        const context = node('div', 'desktop-composer-context'); context.append(this.contextLabel, this.tokenUsage);
        composer.append(context, this.referenceList, this.editor, footer, this.notice);
        this.element.append(header);
        if (!this.options.temporary) this.element.append(this.navigation.tabs);
        this.element.append(this.earlier, this.messages, this.approvals, composer);
        if (!this.options.temporary) this.element.append(this.navigation.library);
        this.updateLocale(); this.renderThreadList(); this.renderMessages(); this.updateComposer();
    }

    private updateLocale(): void {
        this.editor.placeholder = this.options.temporary ? tr('针对所选内容提问…', 'Ask about the selection…') : tr('让 AI 帮你研究、写作或核对证明…', 'Ask AI to research, write, or check a proof…');
        this.loginButton.textContent = tr('登录', 'Sign in');
        this.earlier.textContent = tr('更早的记录', 'Earlier messages');
        this.navigation.updateLocale();
        this.updateComposer();
    }

    setProject(project: AgentProject | undefined, sessions?: DesktopSessionLayout, legacyThreadId?: string): void {
        if (this.project?.root === project?.root) {
            this.project = project; this.renderContext(); return;
        }
        this.storeDraft();
        this.project = project;
        this.activeTab = undefined; this.threads = []; this.models = []; this.providers = []; this.defaultProvider = ''; this.connected = false; this.accountReady = false;
        this.agyConnected = false; this.clearCatalogs(); this.quota.reset(); this.picker.close();
        this.modelLoading = false;
        this.threadResults = []; this.threadQuery = ''; this.nextThreadCursor = undefined; this.threadLoading = false;
        this.sending.clear(); this.requests.clear(); this.conversations.clear(); this.historyPending.clear(); this.renderedMarkdown.clear();
        this.shared.reset(); this.sharedTurns.clear(); this.sharedLimits.clear();
        this.generation++;
        this.navigation.setProject(sessions, legacyThreadId);
        this.activeTab = this.navigation.current;
        this.runtime = this.activeTab.runtime || sessionRuntime(this.activeTab.threadId);
        this.provider = this.runtime === 'agy' ? 'agy' : this.activeTab.provider || '';
        this.model = this.activeTab.model || (this.runtime === 'codex' ? DEFAULT_MODEL : '');
        this.effort = this.activeTab.effort || (this.runtime === 'codex' ? DEFAULT_REASONING_EFFORT : '');
        if (project) this.host.sessionsChanged(this.navigation.layout);
        this.restoreDraft();
        this.renderContext(); this.renderThreadList(); this.renderMessages(); this.renderRequests(); this.updateComposer();
        if (project && !this.transitioning) void this.refresh();
    }

    setTransitioning(transitioning: boolean): void {
        this.transitioning = transitioning;
        this.updateComposer();
        if (!transitioning && this.project && !this.connected) void this.refresh();
    }

    openNewTab(): void { if (this.project && !this.transitioning) { this.navigation.openNew(); this.editor.focus(); } }

    get hasActivity(): boolean {
        return this.sending.size > 0 || this.requests.size > 0 || [...this.conversations.values()].some(view => view.busy) || [...this.sharedTurns.values()].some(turn => !!turn.saving);
    }

    /** Closing a temporary session discards its local state and releases its
     * native sessions. The provider may keep its own native history. */
    async discardTemporary(): Promise<boolean> {
        if (!this.options.temporary) return false;
        if (this.hasActivity) { this.setNotice(tr('请先完成或中断临时讨论。', 'Finish or interrupt the temporary discussion first.')); return false; }
        this.transitioning = true; this.updateComposer();
        const nativeIds = [...this.conversations.keys()];
        const results = await Promise.allSettled(nativeIds.map(id => this.threadRequest(id, sessionRuntime(id) === 'agy' ? 'thread/discard' : 'thread/unsubscribe')));
        const failure = results.find((result, index) => result.status === 'rejected' && sessionRuntime(nativeIds[index]) === 'agy');
        if (failure?.status === 'rejected') { this.transitioning = false; this.setNotice(failure.reason); this.updateComposer(); return false; }
        this.picker.close(); this.quota.close();
        this.options.ownedThreads?.clear();
        this.setProject(undefined); this.drafts.clear(); this.transitioning = false;
        return true;
    }

    showAiSettings(): void {
        void openAiSettings(this.bridge, () => { this.clearCatalogs(); this.quota.reset(); if (this.project) void this.refresh(); });
    }

    showWindowBusy(): void {
        this.setNotice(tr('此项目还有运行中的会话或待确认请求，请先完成或中断它们。', 'A conversation or approval is still active in this project. Finish or interrupt it before closing.'));
    }

    private async refresh(): Promise<void> {
        if (!this.project || this.transitioning) return;
        const generation = this.generation;
        this.notice.textContent = '';
        this.status.textContent = tr('连接中', 'Connecting');
        try {
            const [accountResult, providersResult] = await Promise.allSettled([
                this.bridge.request('account/read', { refreshToken: false }),
                this.bridge.request('modelProvider/list'),
                this.options.temporary ? Promise.resolve() : this.loadThreads(this.threadQuery)
            ]);
            if (generation !== this.generation) return;
            const account = accountResult.status === 'fulfilled' ? accountResult.value : undefined;
            const providers = providersResult.status === 'fulfilled' ? providersResult.value : undefined;
            this.connected = accountResult.status === 'fulfilled';
            this.accountReady = this.connected && (!!account?.account || !account?.requiresOpenaiAuth);
            this.providers = Array.isArray(providers?.data) ? providers.data : [];
            this.defaultProvider = providers?.defaultProviderId || '';
            const rememberedProvider = this.activeTab?.provider || this.threads.find(thread => thread.id === this.currentThread)?.modelProvider;
            if (this.runtime === 'codex') this.provider = this.providers.some(provider => provider.id === rememberedProvider) ? rememberedProvider : this.defaultProvider;
            else this.provider = 'agy';
            if (this.runtime === 'agy' || this.connected) await this.loadModels(generation);
            else if (accountResult.status === 'rejected') this.setNotice(accountResult.reason);
            if (generation !== this.generation) return;
            this.renderThreadList();
            if (this.currentThread) void this.loadSessionHistory(this.currentThread);
            this.updateComposer();
        } catch (error) {
            if (generation !== this.generation) return;
            this.connected = false; this.setNotice(error); this.updateComposer();
        }
    }

    private async loadThreads(query: string, append = false): Promise<void> {
        if (!this.project || this.transitioning || append && (!this.nextThreadCursor || this.threadLoading)) return;
        const generation = this.generation, request = ++this.threadListRequest;
        const cursor = append ? this.nextThreadCursor : undefined;
        this.threadQuery = query; this.threadLoading = true;
        if (!append) { this.threadResults = []; this.nextThreadCursor = undefined; }
        this.renderThreadList();
        try {
            const [codex, agy, shared] = await Promise.allSettled([
                this.bridge.request('thread/list', { limit: 50, sortKey: 'updated_at', sortDirection: 'desc', ...(query ? { searchTerm: query } : {}), ...(cursor ? { cursor } : {}) }),
                append ? Promise.resolve(undefined) : this.bridge.request('agy/thread/list', { ...(query ? { searchTerm: query } : {}) }),
                append ? Promise.resolve() : this.shared.refresh()
            ]);
            if (generation !== this.generation || request !== this.threadListRequest) return;
            const result = codex.status === 'fulfilled' ? codex.value : undefined;
            const agyResult = agy.status === 'fulfilled' ? agy.value : undefined;
            const threads = [result, agyResult].flatMap(value => Array.isArray(value?.data) ? value.data.filter((item: any) => typeof item?.id === 'string' && !this.options.temporaryThreads?.has(item.id)) : []);
            this.threads = [...new Map([...this.threads, ...threads].map(item => [item.id, item])).values()];
            for (const thread of threads) {
                const usage = normalizeSessionUsage(thread.usage), view = this.conversations.get(thread.id);
                if (usage && view && !view.busy) view.usage = usage;
            }
            this.threadResults = [...new Set([...this.threadResults, ...threads.map((item: any) => item.id)])];
            const times = new Map(this.threads.map(thread => [thread.id, Number(thread.updatedAt) || 0]));
            this.threadResults.sort((left, right) => (times.get(right) || 0) - (times.get(left) || 0));
            this.nextThreadCursor = result?.nextCursor || undefined;
            if (this.runtime === 'codex' && codex.status === 'rejected') this.setNotice(codex.reason);
            if (this.runtime === 'agy' && agy.status === 'rejected') this.setNotice(agy.reason);
            if (shared.status === 'rejected') this.setNotice(shared.reason);
        } catch (error) { if (generation === this.generation && request === this.threadListRequest) this.setNotice(error); }
        finally {
            if (generation === this.generation && request === this.threadListRequest) { this.threadLoading = false; this.renderThreadList(); }
        }
    }

    private catalogKey(runtime: AgentRuntime, provider: string): string { return `${runtime}:${provider}`; }

    private providerChoices(): ProviderChoice[] {
        const choices: ProviderChoice[] = (this.providers.length ? this.providers : [{ id: this.defaultProvider, name: 'Codex' }]).map(provider => ({
            runtime: 'codex', id: provider.id || '', name: this.providers.length > 1 ? `Codex · ${provider.name || provider.id}` : 'Codex'
        }));
        if (this.runtime === 'codex' && !choices.some(choice => choice.id === this.provider)) choices.push({ runtime: 'codex', id: this.provider, name: `Codex · ${this.provider}` });
        choices.push({ runtime: 'agy', id: 'agy', name: 'Antigravity (AGY)' });
        return choices.map(choice => {
            const key = this.catalogKey(choice.runtime, choice.id);
            return { ...choice, models: this.catalogs.get(key), loading: this.catalogJobs.has(key), error: this.catalogErrors.get(key) };
        });
    }

    private clearCatalogs(): void { this.catalogs.clear(); this.catalogJobs.clear(); this.catalogErrors.clear(); this.models = []; this.modelRequest++; this.modelLoading = false; }

    private async fetchCatalog(runtime: AgentRuntime, provider: string, refresh = false): Promise<DesktopModel[]> {
        const key = this.catalogKey(runtime, provider), previous = this.catalogs.get(key), pending = this.catalogJobs.get(key);
        if (pending) return pending;
        if (previous && !refresh) return previous;
        const generation = this.generation;
        const job = runtime === 'agy'
            ? this.bridge.request('ai/agyModels').then(rows => groupAgyModels(Array.isArray(rows) ? rows : []))
            : this.bridge.request('model/list', { limit: 100, includeHidden: false, ...(provider ? { modelProvider: provider } : {}) }).then(result => Array.isArray(result?.data) ? result.data : []);
        this.catalogJobs.set(key, job); this.catalogErrors.delete(key); this.updateComposer();
        try {
            const models = await job;
            if (generation === this.generation && this.catalogJobs.get(key) === job) this.catalogs.set(key, models);
            return models;
        } catch (error) {
            if (generation === this.generation && this.catalogJobs.get(key) === job) this.catalogErrors.set(key, error instanceof Error ? error.message : String(error));
            throw error;
        } finally {
            if (generation === this.generation && this.catalogJobs.get(key) === job) { this.catalogJobs.delete(key); this.updateComposer(); }
        }
    }

    private async browseModels(refresh = false): Promise<void> {
        if (!this.project || this.transitioning) return;
        const generation = this.generation;
        await Promise.allSettled(this.providerChoices().map(choice => this.fetchCatalog(choice.runtime, choice.id, refresh)));
        if (generation !== this.generation) return;
        const models = this.catalogs.get(this.catalogKey(this.runtime, this.provider));
        if (models) { this.models = models; this.renderModelChoices(); }
        this.updateComposer();
    }

    private chooseModel(runtime: AgentRuntime, provider: string, model: string): void {
        const models = this.catalogs.get(this.catalogKey(runtime, provider));
        if (!models?.some(item => item.model === model)) return;
        this.runtime = runtime; this.provider = provider; this.models = models;
        if (this.model !== model) this.effort = '';
        this.model = model; this.notice.textContent = ''; this.modelLoading = false; this.modelRequest++;
        this.renderEfforts(); this.rememberModel(); this.updateComposer();
    }

    private async loadModels(generation: number): Promise<void> {
        const runtime = this.runtime, requestedProvider = this.provider, request = ++this.modelRequest;
        this.modelLoading = true; this.updateComposer();
        try {
            const response = await this.fetchCatalog(runtime, requestedProvider);
            if (generation !== this.generation || request !== this.modelRequest || requestedProvider !== this.provider || runtime !== this.runtime) return;
            this.models = response;
            this.renderModelChoices();
        } catch (error) { if (generation === this.generation && request === this.modelRequest) this.setNotice(error); }
        finally { if (generation === this.generation && request === this.modelRequest) { this.modelLoading = false; this.updateComposer(); } }
    }

    private renderModelChoices(): void {
        const nativeChoice = this.runtime === 'agy' ? this.models.find(model => Object.values(model.variants || {}).includes(this.model)) : undefined;
        const selected = this.models.find(model => model.model === this.model) || nativeChoice
            || (this.runtime === 'codex' ? this.models.find(model => model.model === DEFAULT_MODEL) : undefined)
            || this.models.find(model => model.isDefault)
            || this.models[0];
        const selectedModel = selected?.model || '';
        if (nativeChoice) this.effort = Object.entries(nativeChoice.variants || {}).find(([, value]) => value === this.model)?.[0] || '';
        else if (selectedModel !== this.model) this.effort = '';
        this.model = selectedModel;
        this.renderEfforts(); this.rememberModel();
    }

    private rememberModel(): void {
        if (!this.activeTab) return;
        this.activeTab.runtime = this.runtime; this.activeTab.provider = this.provider; this.activeTab.model = this.model; this.activeTab.effort = this.effort;
        this.host.sessionsChanged(this.navigation.layout);
        this.renderThreadList();
    }

    private renderEfforts(): void {
        const model = this.models.find(item => item.model === this.model), efforts = model?.supportedReasoningEfforts || [];
        const preferred = this.runtime === 'codex' && this.model === DEFAULT_MODEL ? DEFAULT_REASONING_EFFORT : model?.defaultReasoningEffort;
        this.effort = [this.effort, preferred, model?.defaultReasoningEffort]
            .find(value => efforts.some((item: any) => item.reasoningEffort === value)) || efforts[0]?.reasoningEffort || '';
    }

    private draftKey(tab = this.activeTab, project = this.project): string {
        return (project?.root || '') + '|' + (tab?.threadId ? 'thread:' + tab.threadId : 'tab:' + (tab?.id || ''));
    }
    private storeDraft(): void {
        if (this.activeTab && this.project) this.drafts.set(this.draftKey(), { text: this.editor.value, references: [...this.refs] });
    }
    private restoreDraft(): void {
        const draft = this.drafts.get(this.draftKey());
        this.editor.value = draft?.text || ''; this.refs = [...(draft?.references || [])];
        this.renderReferences(); this.resizeEditor();
    }

    private resizeEditor(): void {
        this.editor.style.height = 'auto';
        this.editor.style.height = Math.min(184, Math.max(44, this.editor.scrollHeight)) + 'px';
    }

    private getConversation(id: string): Conversation {
        let value = this.conversations.get(id);
        if (!value) {
            value = conversation();
            value.usage = normalizeSessionUsage(this.threads.find(thread => thread.id === id)?.usage) || this.navigation.layout.usage?.[id];
            this.conversations.set(id, value);
        }
        return value;
    }

    private threadRequest(id: string, method: string, params: Record<string, unknown> = {}): Promise<any> {
        return this.bridge.request((sessionRuntime(id) === 'agy' ? 'agy/' : '') + method, { threadId: id, ...params });
    }

    private selectTab(tab: DesktopSessionTab): void {
        if (this.activeTab === tab) return;
        this.storeDraft();
        if (this.activeTab) this.activeTab.scroll = this.messages.scrollTop;
        this.activeTab = tab;
        const id = tab.threadId;
        const thread = this.threads.find(item => item.id === id);
        const summary = id ? this.shared.summaries.get(id) : undefined;
        const lastLane = summary?.lanes.find(lane => lane.id === summary.last?.laneId);
        const runtime = tab.runtime || lastLane?.runtime || sessionRuntime(id);
        const provider = runtime === 'agy' ? 'agy' : tab.provider || (lastLane?.runtime === runtime ? lastLane.provider : undefined) || thread?.modelProvider || this.defaultProvider;
        const providerChanged = provider !== this.provider || runtime !== this.runtime;
        this.runtime = runtime; this.provider = provider;
        this.model = tab.model || (summary?.last?.runtime === runtime ? summary.last.model : undefined) || (runtime === 'agy' ? thread?.model || '' : DEFAULT_MODEL);
        this.effort = tab.effort || (summary?.last?.runtime === runtime ? summary.last.effort : undefined) || (runtime === 'codex' && !tab.model ? DEFAULT_REASONING_EFFORT : '');
        if (providerChanged) {
            this.modelRequest++; this.modelLoading = false;
            const cached = this.catalogs.get(this.catalogKey(runtime, provider));
            if (cached) { this.models = cached; this.renderModelChoices(); }
            else { this.models = []; void this.loadModels(this.generation); }
        }
        else if (this.models.length) this.renderModelChoices();
        else if (!this.modelLoading && (runtime === 'agy' || this.connected)) void this.loadModels(this.generation);
        this.notice.textContent = this.tabNotices.get(tab.id) || '';
        this.restoreDraft(); this.renderThreadList(); this.renderMessages(tab.scroll === undefined);
        if (tab.scroll !== undefined) this.messages.scrollTop = tab.scroll;
        this.renderRequests(); this.updateComposer();
        if (id) void this.loadSessionHistory(id);
    }

    private renderThreadList(): void {
        if (this.options.temporary) return;
        const summaries = this.threads.filter(thread => this.shared.anchor(thread.id) === thread.id && !this.options.temporaryThreads?.has(thread.id)).map(thread => ({
            id: thread.id,
            title: threadTitle(thread),
            busy: !!this.conversations.get(thread.id)?.busy,
            approvals: [...this.requests.values()].filter(request => request.params?.threadId === thread.id).length,
            runtime: sessionRuntime(thread.id)
        }));
        const byId = new Map(summaries.map(item => [item.id, item]));
        for (const record of this.shared.summaries.values()) {
            const lanes = new Set(record.lanes.map(lane => lane.id));
            byId.set(record.id, { id: record.id, title: record.title, runtime: record.last?.runtime || sessionRuntime(record.id),
                busy: [...lanes].some(id => this.conversations.get(id)?.busy) || [...this.sharedTurns.values()].some(turn => turn.anchor === record.id && !!turn.saving),
                approvals: [...this.requests.values()].filter(request => lanes.has(request.params?.threadId)).length });
        }
        const sharedMatches = [...this.shared.summaries.values()].filter(record => !this.threadQuery || record.title.toLowerCase().includes(this.threadQuery.toLowerCase()));
        const results = [...new Set([...this.threadResults.map(id => this.shared.anchor(id)), ...sharedMatches.map(record => record.id)])].filter(id => byId.has(id));
        const times = new Map(this.threads.map(thread => [thread.id, Number(thread.updatedAt) || 0]));
        for (const record of sharedMatches) times.set(record.id, Math.max(record.updatedAt, times.get(record.id) || 0));
        results.sort((a, b) => (times.get(b) || 0) - (times.get(a) || 0));
        this.navigation.setSummaries([...byId.values()], results, !!this.nextThreadCursor, this.threadLoading);
    }

    private canCloseTab(tab: DesktopSessionTab): boolean {
        if (this.sending.has(tab.id)) { this.setNotice(tr('会话正在接收请求，请稍后关闭 Tab。', 'Wait for the conversation request to be accepted before closing the tab.')); return false; }
        if (this.activeTab === tab) this.storeDraft();
        const draft = this.drafts.get(this.draftKey(tab));
        if (!tab.threadId && (draft?.text.trim() || draft?.references.length)) {
            return window.confirm(tr('关闭并丢弃这条未发送的草稿？', 'Close and discard this unsent draft?'));
        }
        return true;
    }

    private tabClosed(tab: DesktopSessionTab): void {
        if (this.activeTab === tab) this.activeTab = undefined;
        if (!tab.threadId) this.drafts.delete(this.draftKey(tab));
        else for (const id of this.shared.summaries.get(tab.threadId)?.lanes.map(lane => lane.id) || [tab.threadId]) void this.releaseThread(id);
        this.tabNotices.delete(tab.id);
    }

    private async releaseThread(id: string): Promise<void> {
        const view = this.conversations.get(id);
        if (!view?.attached || view.busy || this.navigation.isOpen(this.shared.anchor(id)) || this.sharedTurns.has(id)) return;
        view.attached = false;
        view.unsubscribing = this.threadRequest(id, 'thread/unsubscribe').then(() => {}, () => {});
        await view.unsubscribing; view.unsubscribing = undefined;
    }

    private async loadSessionHistory(anchor: string, earlier = false): Promise<void> {
        if (this.transitioning || !this.project) return;
        const generation = this.generation;
        try {
            const record = await this.shared.load(anchor);
            if (generation !== this.generation) return;
            if (record) {
                this.sharedLimits.set(anchor, earlier ? (this.sharedLimits.get(anchor) || 10) + 10 : this.sharedLimits.get(anchor) || 10);
                if (this.currentThread === anchor) {
                    const scroll = this.activeTab?.scroll;
                    this.renderMessages(!earlier && scroll === undefined);
                    if (!earlier && scroll !== undefined) this.messages.scrollTop = scroll;
                    this.renderThreadList(); this.updateComposer();
                }
                return;
            }
            if (earlier || !this.getConversation(anchor).historyLoaded) await this.loadHistory(anchor, earlier);
        } catch (error) { if (generation === this.generation && this.currentThread === anchor) this.setNotice(error); }
    }

    private async loadHistory(id: string, earlier = false): Promise<void> {
        if (this.historyPending.has(id) || this.transitioning || !this.project) return;
        const generation = this.generation;
        const view = this.getConversation(id);
        if (earlier && !view.nextCursor) return;
        this.historyPending.add(id);
        try {
            if (view.unsubscribing) await view.unsubscribing;
            const result = await this.threadRequest(id, 'thread/turns/list', { limit: 10, sortDirection: 'desc', itemsView: 'full', ...(earlier ? { cursor: view.nextCursor } : {}) });
            if (generation !== this.generation) return;
            if (sessionRuntime(id) === 'agy') view.attached = true;
            const historical: string[] = [];
            for (const turn of [...(result?.data || [])].reverse()) for (const item of turn?.items || []) {
                if (!item?.id) continue;
                if (!view.entries.has(item.id)) view.entries.set(item.id, { ...item, complete: true });
                historical.push(item.id);
            }
            view.order = [...new Set([...historical, ...view.order])];
            view.nextCursor = result?.nextCursor || undefined; view.historyLoaded = true;
            if (this.currentThread === id) {
                const scroll = this.activeTab?.scroll;
                this.renderMessages(!earlier && scroll === undefined);
                if (!earlier && scroll !== undefined) this.messages.scrollTop = scroll;
                this.updateComposer();
            }
            if (!this.threads.some(item => item.id === id)) {
                void this.threadRequest(id, 'thread/read', { includeTurns: false }).then(result => {
                    if (generation === this.generation && result?.thread?.id === id) { this.threads.unshift(result.thread); this.renderThreadList(); }
                }).catch(() => {});
            }
            if (sessionRuntime(id) === 'agy' && !this.navigation.isOpen(id)) void this.releaseThread(id);
        } catch (error) { if (generation === this.generation && this.currentThread === id) this.setNotice(error); }
        finally { if (generation === this.generation) this.historyPending.delete(id); }
    }

    addReferences(content: ReaderReferenceContent[]): void {
        if (!this.project) return;
        for (const reference of content) if (!this.refs.some(item => item.resource.uri === reference.resource.uri && item.resource.text === reference.resource.text)) this.refs.push(reference);
        this.storeDraft(); this.renderReferences(); this.updateComposer(); this.editor.focus();
    }

    private renderContext(): void {
        this.contextLabel.textContent = this.project?.path ? tr('当前文档  ', 'Current document  ') + this.project.path.split('/').pop() : this.project?.name || tr('请先打开项目', 'Open a project');
        this.contextLabel.title = this.project?.path || this.project?.root || '';
    }

    private renderReferences(): void {
        this.referenceList.replaceChildren();
        this.refs.forEach((reference, index) => {
            const chip = node('span', 'desktop-reference-chip');
            chip.title = reference.resource.text;
            chip.append(readerIcon('quote', 12), node('span', '', reference.resource.text.split('\n')[0].slice(0, 36)),
                iconButton('x', tr('移除引用', 'Remove reference'), () => { this.refs.splice(index, 1); this.storeDraft(); this.renderReferences(); this.updateComposer(); }));
            this.referenceList.append(chip);
        });
    }

    private async startNative(generation: number, runtime: AgentRuntime, model: string, provider: string, prompt: string): Promise<string> {
        const result = await this.bridge.request(runtime === 'agy' ? 'agy/thread/start' : 'thread/start', { ...(model ? { model } : {}), ...(provider ? { modelProvider: provider } : {}),
            ...(this.options.temporary ? { ephemeral: true } : {}), ...(runtime === 'agy' ? { title: prompt.replace(/\s+/g, ' ').slice(0, 90) } : { serviceName: 'math-workspace' }) });
        if (generation !== this.generation) throw new Error(tr('项目已切换。', 'The project changed.'));
        const thread = result?.thread;
        if (typeof thread?.id !== 'string') throw new Error(tr('运行时未创建有效会话。', 'The runtime did not return a valid conversation.'));
        if (this.options.temporary) {
            this.options.temporaryThreads?.add(thread.id);
            this.options.ownedThreads?.add(thread.id);
        }
        if (!thread.name && !thread.preview) thread.preview = prompt.replace(/\s+/g, ' ').slice(0, 90);
        this.threads.unshift(thread);
        if (!this.threadQuery || threadTitle(thread).includes(this.threadQuery)) this.threadResults.unshift(thread.id);
        const view = this.getConversation(thread.id); view.attached = true; view.historyLoaded = true;
        return thread.id;
    }

    private async resumeNative(id: string, provider: string, generation: number): Promise<void> {
        const view = this.getConversation(id);
        if (view.unsubscribing) await view.unsubscribing;
        if (view.attached) return;
        await this.threadRequest(id, 'thread/resume', { excludeTurns: true, ...(provider ? { modelProvider: provider } : {}) });
        if (generation !== this.generation) throw new Error(tr('项目已切换。', 'The project changed.'));
        view.attached = true;
    }

    private async importNativeHistory(id: string, generation: number): Promise<ConversationExchange[]> {
        const exchanges: ConversationExchange[] = [];
        let cursor: string | undefined;
        do {
            const page = await this.threadRequest(id, 'thread/turns/list', { limit: 50, sortDirection: 'desc', itemsView: 'full', ...(cursor ? { cursor } : {}) });
            if (generation !== this.generation) throw new Error(tr('项目已切换。', 'The project changed.'));
            const turns = Array.isArray(page?.data) ? page.data : [];
            exchanges.unshift(...[...turns].reverse().map(turn => ({
                id: typeof turn.id === 'string' && turn.id ? turn.id : crypto.randomUUID(), laneId: id, runtime: sessionRuntime(id),
                model: typeof turn.model === 'string' ? turn.model : '', effort: typeof turn.effort === 'string' ? turn.effort : '',
                status: turn.status || 'completed', items: archiveItems(Array.isArray(turn.items) ? turn.items : [])
            })));
            const next = page?.nextCursor || undefined;
            if (next && next === cursor) throw new Error('Conversation history cursor did not advance.');
            cursor = next;
        } while (cursor);
        if (sessionRuntime(id) === 'agy') this.getConversation(id).attached = true;
        return exchanges;
    }

    private async ensureThread(tab: DesktopSessionTab, project: AgentProject, generation: number, runtime: AgentRuntime, model: string, provider: string, prompt: string): Promise<string> {
        const anchor = tab.threadId;
        if (anchor) {
            let record = await this.shared.load(anchor, true);
            let thread = this.threads.find(item => item.id === anchor);
            if (!record && !thread) {
                const result = await this.threadRequest(anchor, 'thread/read', { includeTurns: false });
                thread = result?.thread;
                if (thread?.id === anchor) this.threads.unshift(thread);
            }
            if (generation !== this.generation) throw new Error(tr('项目已切换。', 'The project changed.'));
            const originalRuntime = sessionRuntime(anchor), originalProvider = originalRuntime === 'agy' ? 'agy' : thread?.modelProvider || this.defaultProvider || provider;
            if (!record && originalRuntime === runtime && originalProvider === provider) {
                await this.resumeNative(anchor, originalProvider, generation);
                return anchor;
            }
            await this.shared.claim(anchor);
            record = await this.shared.load(anchor, true);
            if (!record) {
                this.notice.textContent = tr('正在准备跨运行时讨论记录…', 'Preparing the cross-runtime conversation…');
                const exchanges = await this.importNativeHistory(anchor, generation);
                record = await this.shared.create(anchor, tab.title || threadTitle(thread), { id: anchor, runtime: originalRuntime, provider: originalProvider, receivedThrough: exchanges.length }, exchanges);
            }
            let lane = conversationLane(record, runtime, provider);
            if (!lane) {
                const id = await this.startNative(generation, runtime, model, provider, prompt);
                record = await this.shared.link(record, { id, runtime, provider, receivedThrough: 0 });
                lane = conversationLane(record, runtime, provider);
                if (!lane || lane.id !== id) throw new Error('Could not link the new runtime to this conversation.');
            }
            await this.resumeNative(lane.id, lane.provider, generation);
            this.renderThreadList();
            return lane.id;
        }
        const oldKey = this.draftKey(tab, project);
        const id = await this.startNative(generation, runtime, model, provider, prompt);
        const title = threadTitle(this.threads.find(item => item.id === id));
        this.navigation.attach(tab, id, title);
        if (this.options.temporary) await this.shared.create(id, title, { id, runtime, provider, receivedThrough: 0 }, []);
        const draft = this.drafts.get(oldKey);
        if (draft) { this.drafts.set(this.draftKey(tab, project), draft); this.drafts.delete(oldKey); }
        this.renderThreadList();
        return id;
    }

    private async send(): Promise<void> {
        const tab = this.activeTab, project = this.project;
        const runtime = this.runtime;
        const ready = runtime === 'agy' ? !!this.models.length : this.connected && this.accountReady;
        if (!tab || !project || this.transitioning || this.modelLoading || !this.model || this.sending.has(tab.id) || !ready || !this.editor.value.trim() && !this.refs.length) return;
        const activeNative = this.currentNativeThread;
        if (runtime === 'agy' && activeNative && this.getConversation(activeNative).busy) return;
        const generation = this.generation, textValue = this.editor.value, references = [...this.refs];
        const prompt = textValue.trim() || tr('请查看所附数学内容。', 'Review the attached mathematical content.');
        const { provider, effort } = this;
        const model = this.models.find(item => item.model === this.model)?.variants?.[effort] || this.model;
        this.storeDraft();
        this.tabNotices.delete(tab.id);
        this.sending.add(tab.id); this.notice.textContent = ''; this.updateComposer();
        try {
            const unsaved = [...this.sharedTurns.values()].find(turn => turn.anchor === tab.threadId && turn.finished);
            if (unsaved) await this.saveSharedTurn(unsaved);
            const id = await this.ensureThread(tab, project, generation, runtime, model, provider, prompt);
            if (generation !== this.generation) throw new Error(tr('项目已切换。', 'The project changed.'));
            const view = this.getConversation(id);
            const input = [{ type: 'text', text: prompt, text_elements: [] }];
            // The native connection already binds cwd and MCP to this project. Only
            // send document transitions and explicitly selected source attachments.
            if (project.path && project.path !== view.lastDocument) input.push({ type: 'text', text: 'Math Workspace current document: ' + project.path, text_elements: [] });
            input.push(...references.map(reference => ({ type: 'text', text: reference.resource.text, text_elements: [] })));
            if (view.busy && view.turnId) await this.threadRequest(id, 'turn/steer', { expectedTurnId: view.turnId, input });
            else {
                const record = this.shared.record(tab.threadId);
                if (record) {
                    const lane = record.lanes.find(lane => lane.id === id);
                    if (!lane) throw new Error('The selected runtime is unavailable.');
                    const handoff = buildConversationHandoff(record, lane, !!this.options.temporary);
                    this.sharedTurns.set(id, { anchor: record.id, lane, id: crypto.randomUUID(), model, effort, firstItem: view.order.length, input: [...input], handoff: handoff.text, context: handoff.info });
                    if (handoff.text) input.push({ type: 'text', text: handoff.text, text_elements: [] });
                }
                const response = await this.threadRequest(id, 'turn/start', { input, ...(model ? { model } : {}), ...(runtime === 'codex' && effort ? { effort } : {}) });
                if (response?.turn?.id && !view.completedTurns.has(response.turn.id) && response.turn.status !== 'completed' && response.turn.status !== 'failed' && response.turn.status !== 'interrupted') {
                    view.turnId = response.turn.id; view.busy = true;
                }
                if (response?.turn?.id && ['completed', 'failed', 'interrupted'].includes(response.turn.status) && !view.completedTurns.has(response.turn.id)) {
                    this.completeTurn(id, view, response.turn);
                }
            }
            view.lastDocument = project.path;
            if (generation === this.generation) {
                if (this.activeTab === tab) this.notice.textContent = '';
                const key = this.draftKey(tab, project), draft = this.drafts.get(key);
                const unchanged = draft?.text === textValue && draft.references.length === references.length && draft.references.every((reference, index) => reference === references[index]);
                if (unchanged) this.drafts.delete(key);
                if (unchanged && this.activeTab === tab) { this.editor.value = ''; this.refs = []; this.renderReferences(); this.resizeEditor(); }
            }
            if (runtime === 'codex' && !this.options.temporary) void this.associate(id, project, references);
        } catch (error) {
            if (generation === this.generation) {
                const pending = [...this.sharedTurns.values()].find(turn => turn.anchor === tab.threadId);
                if (pending && !pending.finished && !this.getConversation(pending.lane.id).busy) this.sharedTurns.delete(pending.lane.id);
                this.tabNotices.set(tab.id, error instanceof Error ? error.message : String(error));
                if (this.activeTab === tab) this.setNotice(error);
            }
        }
        finally {
            if (generation === this.generation) {
                this.sending.delete(tab.id);
                if (tab.threadId && ![...this.sharedTurns.values()].some(turn => turn.anchor === tab.threadId && !turn.finished)) {
                    const saving = [...this.sharedTurns.values()].find(turn => turn.anchor === tab.threadId)?.saving;
                    if (!saving) await this.shared.release(tab.threadId).catch(error => this.setNotice(error));
                }
                this.renderThreadList(); this.updateComposer();
            }
        }
    }

    private async associate(id: string, project: AgentProject, references: ReaderReferenceContent[]): Promise<void> {
        if (!project.id || project.root !== this.project?.root) return;
        const identities = [...new Set(references.map(item => /^Object:\s*(h-[^\s]+)\s*$/m.exec(item.resource.text)?.[1]).filter(Boolean))];
        const results = await Promise.allSettled(identities.map(formalId => this.bridge.request('thread/attachment/add', {
            threadId: id, attachmentType: 'math-workspace.object', identityKey: project.id + ':' + formalId,
            payload: { projectRoot: project.root, formalId }
        })));
        if (results.some(result => result.status === 'rejected') && this.currentThread === this.shared.anchor(id)) this.notice.textContent = tr('消息已发送，部分数学对象关联暂未保存。', 'Message sent. Some object associations could not be saved.');
    }

    private async interrupt(): Promise<void> {
        const id = this.currentNativeThread, turnId = id ? this.getConversation(id).turnId : undefined;
        if (!id || !turnId) return;
        try { await this.threadRequest(id, 'turn/interrupt', { turnId }); }
        catch (error) { this.setNotice(error); }
    }

    private async fork(): Promise<void> {
        const anchor = this.currentThread, record = this.shared.record(anchor);
        const id = this.currentNativeThread || record?.exchanges.at(-1)?.laneId, generation = this.generation;
        if (!id || this.transitioning || this.getConversation(id).busy) return;
        try {
            const result = await this.threadRequest(id, 'thread/fork', { excludeTurns: true });
            if (generation !== this.generation) return;
            if (!result?.thread?.id) throw new Error(tr('无法分叉会话。', 'Could not fork the conversation.'));
            if (record) {
                const lane = record.lanes.find(lane => lane.id === id);
                if (!lane) throw new Error('Conversation lane is unavailable.');
                const forkId = result.thread.id;
                await this.shared.claim(forkId);
                try {
                    const exchanges = record.exchanges.map(exchange => exchange.laneId === id ? { ...exchange, laneId: forkId } : exchange);
                    await this.shared.create(forkId, threadTitle(result.thread), { ...lane, id: forkId }, exchanges);
                } finally { await this.shared.release(forkId); }
            }
            this.threads.unshift(result.thread); this.threadResults.unshift(result.thread.id); this.getConversation(result.thread.id).attached = true;
            this.navigation.openThread(result.thread.id, threadTitle(result.thread)); this.renderThreadList();
        } catch (error) { this.setNotice(error); }
    }

    private async login(): Promise<void> {
        try {
            const result = await this.bridge.request('account/login/start', { type: 'chatgpt' });
            if (result?.authUrl) await this.bridge.openExternal(result.authUrl);
            this.notice.textContent = tr('请在浏览器中完成登录。', 'Complete sign-in in your browser.');
        } catch (error) { this.setNotice(error); }
    }

    private upsert(view: Conversation, item: any, complete = false): void {
        if (typeof item?.id !== 'string') return;
        if (!view.entries.has(item.id)) view.order.push(item.id);
        view.entries.set(item.id, { ...view.entries.get(item.id), ...item, complete });
    }

    private async saveSharedTurn(turn: SharedTurn): Promise<void> {
        if (turn.saving) return turn.saving;
        if (!turn.finished) return;
        const generation = this.generation;
        const work = async () => {
            try {
                await this.shared.claim(turn.anchor);
                const record = await this.shared.load(turn.anchor, true);
                if (!record) throw new Error('The shared conversation could not be loaded.');
                await this.shared.append(record, turn.finished!, turn.context.through);
                if (generation === this.generation) {
                    this.sharedTurns.delete(turn.lane.id);
                    if (this.currentThread === turn.anchor) this.scheduleMessages();
                }
            } finally {
                await this.shared.release(turn.anchor);
            }
        };
        turn.saving = work();
        this.updateComposer();
        try { await turn.saving; }
        catch (error) {
            if (generation === this.generation && this.currentThread === turn.anchor) this.setNotice(tr('讨论记录暂未保存，下次发送时会重试。', 'Conversation history could not be saved. The next send will retry.') + ' ' + String(error));
            throw error;
        } finally {
            turn.saving = undefined;
            if (generation === this.generation) {
                if (!this.navigation.isOpen(turn.anchor) && !this.options.temporary) void this.releaseThread(turn.lane.id);
                this.renderThreadList(); this.updateComposer();
            }
        }
    }

    private completeTurn(id: string, view: Conversation, nativeTurn: any): void {
        if (nativeTurn?.id && view.completedTurns.has(nativeTurn.id)) return;
        if (nativeTurn?.id) view.completedTurns.add(nativeTurn.id);
        view.turnId = undefined; view.busy = false;
        for (const item of nativeTurn?.items || []) this.upsert(view, item, true);
        view.error = nativeTurn?.error?.message;
        const pending = this.sharedTurns.get(id);
        if (pending && !pending.finished) {
            const items = archiveItems(view.order.slice(pending.firstItem).map(key => view.entries.get(key)), pending.handoff);
            if (!items.some(item => item.type === 'userMessage')) items.unshift({ id: pending.id + ':user', type: 'userMessage', content: pending.input, complete: true });
            pending.finished = { id: pending.id, laneId: id, runtime: pending.lane.runtime, model: pending.model, effort: pending.effort, status: nativeTurn?.status || 'interrupted', items,
                ...(pending.context.forwarded || pending.context.omitted ? { handoff: pending.context } : {}) };
            void this.saveSharedTurn(pending).catch(() => {});
        }
        this.quota.turnCompleted(sessionRuntime(id));
        if (!this.navigation.isOpen(this.shared.anchor(id))) void this.releaseThread(id);
    }

    private handleEvent(event: AgentEvent): void {
        if (!this.project || event.projectRoot && event.projectRoot !== this.project.root) return;
        if (event.kind !== 'connection') {
            const id = event.params?.threadId;
            if (typeof id === 'string') {
                if (this.options.temporary ? !this.options.ownedThreads?.has(id) : this.options.temporaryThreads?.has(id)) return;
            } else if (this.options.temporary && event.kind === 'request') return;
        }
        if (event.kind === 'connection') {
            const runtime = event.runtime || 'codex';
            if (runtime === 'agy') this.agyConnected = event.state === 'ready';
            else this.connected = event.state === 'ready';
            if (event.state === 'disconnected') {
                for (const [id, view] of this.conversations) if (sessionRuntime(id) === runtime) {
                    if (view.busy && this.sharedTurns.has(id)) this.completeTurn(id, view, { id: view.turnId, status: 'interrupted', error: { message: event.message } });
                    view.busy = false; view.turnId = undefined; view.attached = false;
                }
                for (const [id, request] of this.requests) if ((request.runtime || 'codex') === runtime) this.requests.delete(id);
                this.renderRequests();
                if (event.message && !this.transitioning && runtime === this.runtime) this.notice.textContent = event.message;
            }
            this.renderThreadList(); this.updateComposer(); return;
        }
        if (event.kind === 'request') { this.requests.set(event.id, event); this.renderRequests(); this.renderThreadList(); this.updateComposer(); return; }
        const { method, params } = event;
        if (method === 'account/login/completed') { void this.refresh(); return; }
        if (method === 'serverRequest/resolved') { this.requests.delete(params.requestId); this.renderRequests(); this.renderThreadList(); this.updateComposer(); return; }
        if (method === 'thread/name/updated') {
            const thread = this.threads.find(item => item.id === params.threadId);
            if (thread) { thread.name = params.threadName ?? params.name; this.renderThreadList(); }
            return;
        }
        const id = params?.threadId;
        if (typeof id !== 'string') return;
        const view = this.getConversation(id);
        if (method === 'thread/tokenUsage/updated' || method === 'agy/usage') {
            const usage = method === 'agy/usage' ? normalizeSessionUsage(params.usage) : codexUsage(params.tokenUsage);
            if (usage) { view.usage = usage; this.navigation.rememberUsage(id, usage); }
            if (this.shared.anchor(id) === this.currentThread) this.updateComposer();
            return;
        } else if (method === 'turn/started') {
            view.turnId = params.turn?.id; view.busy = true; view.error = undefined;
            for (const item of params.turn?.items || []) this.upsert(view, item);
        } else if (method === 'turn/completed') {
            this.completeTurn(id, view, params.turn);
        } else if (method === 'item/started' || method === 'item/completed') {
            this.upsert(view, params.item, method === 'item/completed');
        } else if (method === 'item/agentMessage/delta' || method === 'item/commandExecution/outputDelta' || method === 'item/reasoning/summaryTextDelta') {
            const itemId = params.itemId;
            const prev = view.entries.get(itemId) || { id: itemId, type: method.includes('agentMessage') ? 'agentMessage' : method.includes('commandExecution') ? 'commandExecution' : 'reasoning' };
            const key = prev.type === 'commandExecution' ? 'aggregatedOutput' : 'text';
            this.upsert(view, { ...prev, [key]: (prev[key] || '') + (params.delta || '') });
        } else if (method === 'turn/plan/updated') {
            this.upsert(view, { id: 'plan:' + params.turnId, type: 'plan', text: (Array.isArray(params.plan) ? params.plan : []).map((step: any) => (step.status === 'completed' ? '✓ ' : '· ') + step.step).join('\n') });
        } else return;
        if (this.shared.anchor(id) === this.currentThread) this.scheduleMessages();
        if (method === 'turn/started' || method === 'turn/completed') { this.renderThreadList(); this.updateComposer(); }
    }

    private scheduleMessages(): void {
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => { this.frame = 0; this.renderMessages(); });
    }

    private renderMessages(forceBottom = false): void {
        const wasBottom = this.messages.scrollHeight - this.messages.clientHeight - this.messages.scrollTop < 80;
        const open = new Set([...this.messages.querySelectorAll<HTMLDetailsElement>('details[open]')].map(item => item.dataset.item));
        this.messages.replaceChildren();
        const anchor = this.currentThread, record = this.shared.record(anchor);
        const pending = record && [...this.sharedTurns.values()].find(turn => turn.anchor === anchor);
        const nativeId = pending?.lane.id || this.currentNativeThread;
        const view = nativeId ? this.getConversation(nativeId) : undefined;
        const limit = anchor ? this.sharedLimits.get(anchor) || 10 : 10;
        const displayExchange = (exchange: ConversationExchange) => exchange.items.map((item, index) => ({
            ...item, id: exchange.id + ':' + item.id, runtime: exchange.runtime, model: exchange.model, ...(index === 0 ? { handoffInfo: exchange.handoff } : {})
        }));
        let entries: any[];
        if (record) {
            entries = record.exchanges.slice(-limit).flatMap(displayExchange);
            if (pending?.finished) entries.push(...displayExchange(pending.finished));
            else if (pending && view) {
                const live = view.order.slice(pending.firstItem).map(id => view.entries.get(id)).filter(Boolean).map(item => ({
                    ...(item.type === 'userMessage' ? archiveItems([item], pending.handoff)[0] : item),
                    runtime: pending.lane.runtime, model: pending.model
                }));
                if (!live.some(item => item.type === 'userMessage')) live.unshift({ id: pending.id + ':user', type: 'userMessage', content: pending.input, complete: true });
                if (live.length && (pending.context.forwarded || pending.context.omitted)) live[0].handoffInfo = pending.context;
                entries.push(...live);
            }
        } else entries = (view?.order || []).map(id => ({ ...view!.entries.get(id), runtime: sessionRuntime(nativeId) })).filter(item => item.id);
        this.earlier.hidden = record ? record.exchanges.length <= limit : !view?.nextCursor;
        if (!entries.length) {
            const empty = node('div', 'desktop-agent-empty');
            empty.append(readerIcon('quote', 26), node('h3', '', this.options.temporary ? tr('围绕所选内容讨论', 'Discuss the selected passage') : tr('从数学对象开始', 'Begin with the mathematics')),
                node('p', '', this.options.temporary ? tr('关闭后清除工作台中的临时记录。', 'Closing clears the temporary discussion from this workspace.') : tr('选中正文、公式或证明加入会话，也可以直接提出研究问题。', 'Select a passage or formula to reference, or ask a research question.')));
            this.messages.append(empty);
        }
        let activity: any[] = [];
        const flushActivity = () => {
            if (!activity.length) return;
            const entries = activity; activity = [];
            const group = node('details', 'desktop-activity-group'); group.dataset.item = 'group:' + entries[0].id;
            const complete = entries.filter(item => item.complete).length;
            group.append(node('summary', '', (complete === entries.length ? '✓ ' : '· ') + tr('工具活动 ', 'Tool activity ') + entries.length));
            const list = node('div', 'desktop-activity-list');
            let limit = 60;
            const populate = () => {
                if (list.childElementCount) return;
                for (const item of entries.slice(0, limit)) {
                    const details = node('details', 'desktop-tool-entry'); details.dataset.item = item.id; details.open = open.has(item.id);
                    const label = item.type === 'commandExecution' ? item.command || tr('执行命令', 'Command')
                        : item.type === 'fileChange' ? tr('文件变更', 'File changes') : item.type === 'reasoning' ? tr('推理过程', 'Reasoning')
                        : item.type === 'plan' ? tr('任务计划', 'Plan') : [item.server, item.tool].filter(Boolean).join(' / ') || item.type;
                    details.append(node('summary', '', (item.complete ? '✓ ' : '· ') + String(label).slice(0, 130)));
                    const value = item.aggregatedOutput || item.text || (Array.isArray(item.summary) ? item.summary.join('\n') : '') || item.changes || item.result || item.error || item;
                    details.append(node('pre', '', concise(value))); list.append(details);
                }
                if (entries.length > limit) {
                    const more = node('button', 'desktop-text-button', tr('更多工具活动', 'More tool activity')); more.type = 'button';
                    more.addEventListener('click', () => { limit += 60; list.replaceChildren(); populate(); }); list.append(more);
                }
            };
            group.append(list); group.open = open.has(group.dataset.item);
            if (group.open) populate();
            group.addEventListener('toggle', () => { if (group.open) populate(); });
            this.messages.append(group);
        };
        for (const item of entries) {
            if (!item) continue;
            const id = item.id;
            if (item.handoffInfo) {
                flushActivity();
                const info: ConversationHandoff = item.handoffInfo;
                const details = node('details', 'desktop-handoff');
                details.dataset.item = id + ':handoff'; details.open = open.has(details.dataset.item);
                details.append(node('summary', '', tr('跨运行时上下文', 'Cross-runtime context') + ' · ' + info.forwarded),
                    node('p', '', tr(`本轮转发 ${info.forwarded} 段问答，${info.excerpted} 段为原文节选，${info.omitted} 段按需补取。`, `This turn forwarded ${info.forwarded} exchanges, including ${info.excerpted} excerpts; ${info.omitted} can be retrieved on demand.`)));
                this.messages.append(details);
            }
            if (item.type === 'agentMessage' || item.type === 'userMessage') {
                flushActivity();
                const section = node('section', 'desktop-message ' + (item.type === 'userMessage' ? 'is-user' : 'is-agent'));
                section.append(node('div', 'desktop-message-author', item.type === 'userMessage' ? tr('你', 'You') : [item.runtime === 'agy' ? 'AGY' : 'Codex', item.model].filter(Boolean).join(' · ')));
                const body = node('div', 'desktop-message-body');
                const parts = item.type === 'userMessage' && Array.isArray(item.content) ? item.content.filter((part: any) => part?.type === 'text') : [];
                const text = parts.length > 1 ? parts[0].text : messageText(item);
                if (item.complete || item.type === 'userMessage') {
                    const path = this.project?.path || '', language = readerPreferences.snapshot().language;
                    let cached = this.renderedMarkdown.get(id);
                    if (!cached || cached.text !== text || cached.language !== language || cached.path !== path) {
                        cached = { text, language, path, html: renderReadingDocument(this.markdown, text || '', { currentFilePath: path, labels: {}, pages: this.project?.pages || [], language }).html };
                        this.renderedMarkdown.set(id, cached);
                    }
                    body.innerHTML = cached.html;
                    body.addEventListener('click', event => this.openMessageLink(event));
                } else body.textContent = text;
                section.append(body);
                if (parts.length > 1) {
                    const details = node('details', 'desktop-message-context'); details.append(node('summary', '', tr('上下文引用', 'Context references')), node('pre', '', parts.slice(1).map((part: any) => part.text).join('\n\n')));
                    section.append(details);
                }
                this.messages.append(section);
            } else activity.push(item);
        }
        flushActivity();
        if (view?.error) this.messages.append(node('p', 'desktop-agent-error', view.error));
        if (view?.busy) this.messages.append(node('div', 'desktop-agent-working', sessionRuntime(nativeId) === 'agy' ? tr('AGY 正在工作…', 'AGY is working…') : tr('Codex 正在工作…', 'Codex is working…')));
        if (forceBottom || wasBottom) this.messages.scrollTop = this.messages.scrollHeight;
    }

    private openMessageLink(event: MouseEvent): void {
        const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a');
        if (!link) return;
        event.preventDefault();
        const href = link.getAttribute('href') || '';
        let parsed: URL;
        try { parsed = new URL(href, location.href); } catch { return; }
        const local = link.dataset.readerPage || parsed.searchParams.get('path');
        if (local) { this.host.openSource(local, undefined, parsed.hash.slice(1)); return; }
        let path = href;
        if (path.startsWith('file://')) path = decodeURIComponent(new URL(path).pathname);
        const match = /^(.*?):(\d+)(?::\d+)?$/.exec(path);
        const file = match?.[1] || path;
        if (this.project && file.startsWith(this.project.root + '/')) { this.host.openSource(file.slice(this.project.root.length + 1), match ? Number(match[2]) : undefined); return; }
        if (/^https?:\/\//i.test(href)) void this.bridge.openExternal(href).catch(error => this.setNotice(error));
    }

    private renderRequests(): void {
        this.approvals.replaceChildren();
        const background = [...this.requests.values()].filter(request => typeof request.params?.threadId === 'string' && this.shared.anchor(request.params.threadId) !== this.currentThread);
        if (background.length) {
            const pending = node('button', 'desktop-background-approval', tr(`其他会话 · ${background.length} 项待确认`, `Other conversations · ${background.length} approvals`));
            pending.type = 'button'; pending.addEventListener('click', () => this.navigation.openThread(this.shared.anchor(background[0].params.threadId))); this.approvals.append(pending);
        }
        for (const request of this.requests.values()) {
            if (typeof request.params?.threadId === 'string' && this.shared.anchor(request.params.threadId) !== this.currentThread) continue;
            const card = node('section', 'desktop-approval');
            const params = request.params || {};
            card.append(node('strong', '', request.method.includes('requestUserInput') ? tr('Codex 需要你的回答', 'Codex needs your input') : tr('需要确认', 'Approval required')));
            const actions = node('div', 'desktop-approval-actions');
            const action = (label: string, callback: () => void, primary = false) => {
                const button = node('button', primary ? 'desktop-primary-button' : 'desktop-text-button', label); button.type = 'button'; button.addEventListener('click', callback); actions.append(button);
            };
            const respond = (result?: unknown, error?: string) => { void this.reply(request.id, result, error); };
            if (request.method === 'agy/requestPermission') {
                card.append(node('p', '', params.toolCall?.title || tr('AGY 请求工具权限', 'AGY requests tool permission')), node('pre', '', concise(params.toolCall?.rawInput || params.toolCall, 4000)));
                action(tr('取消', 'Cancel'), () => respond({ outcome: { outcome: 'cancelled' } }));
                for (const option of Array.isArray(params.options) ? params.options : []) {
                    if (typeof option.optionId !== 'string') continue;
                    action(option.name || option.optionId, () => respond({ outcome: { outcome: 'selected', optionId: option.optionId } }), option.kind === 'allow_once');
                }
            } else if (request.method.endsWith('/requestApproval') && !request.method.includes('/permissions/')) {
                card.append(node('p', '', params.reason || params.command || request.method), node('pre', '', concise({ command: params.command, cwd: params.cwd, network: params.networkApprovalContext, grantRoot: params.grantRoot }, 4000)));
                action(tr('拒绝', 'Decline'), () => respond({ decision: 'decline' }));
                action(tr('本次允许', 'Allow once'), () => respond({ decision: 'accept' }), true);
                if (!params.availableDecisions || params.availableDecisions.includes('acceptForSession')) action(tr('本会话允许', 'Allow for session'), () => respond({ decision: 'acceptForSession' }));
            } else if (request.method === 'item/permissions/requestApproval') {
                const permissions = Object.fromEntries(Object.entries(params.permissions || {}).filter(([, value]) => value != null));
                card.append(node('p', '', params.reason || tr('额外权限', 'Additional permissions')), node('pre', '', concise(permissions, 4000)));
                action(tr('拒绝', 'Decline'), () => respond({ permissions: {}, scope: 'turn' }));
                action(tr('允许此次权限', 'Grant for this turn'), () => respond({ permissions, scope: 'turn' }), true);
            } else if (request.method === 'item/tool/requestUserInput') {
                const inputs: Array<{ id: string; input: HTMLInputElement | HTMLSelectElement }> = [];
                for (const question of params.questions || []) {
                    card.append(node('p', '', question.question || question.header || ''));
                    const input = question.options?.length && !question.isOther ? node('select') : node('input');
                    if (input instanceof HTMLSelectElement) input.replaceChildren(...question.options.map((item: any) => option(item.label, item.label)));
                    else { input.type = question.isSecret ? 'password' : 'text'; input.placeholder = question.options?.map((item: any) => item.label).join(' / ') || ''; }
                    inputs.push({ id: question.id, input }); card.append(input);
                }
                action(tr('提交回答', 'Submit answers'), () => respond({ answers: Object.fromEntries(inputs.map(item => [item.id, { answers: [item.input.value] }])) }), true);
                action(tr('取消', 'Cancel'), () => respond({ answers: {} }));
            } else if (request.method === 'mcpServer/elicitation/request') {
                card.append(node('p', '', params.message || params.serverName || 'MCP'));
                if (params.mode === 'url' && params.url) {
                    action(tr('打开链接', 'Open link'), () => { void this.bridge.openExternal(params.url).catch(error => this.setNotice(error)); });
                    action(tr('确认', 'Confirm'), () => respond({ action: 'accept', content: null, _meta: null }), true);
                } else {
                    card.append(node('pre', '', concise(params.requestedSchema, 4000)));
                    const field = node('textarea'); field.placeholder = 'JSON'; field.value = '{}'; card.append(field);
                    action(tr('提交', 'Submit'), () => { try { respond({ action: 'accept', content: JSON.parse(field.value), _meta: null }); } catch { this.notice.textContent = tr('请输入有效 JSON。', 'Enter valid JSON.'); } }, true);
                }
                action(tr('拒绝', 'Decline'), () => respond({ action: 'decline', content: null, _meta: null }));
            } else {
                card.append(node('p', '', request.method), node('pre', '', concise(params, 4000)));
                action(tr('取消请求', 'Cancel request'), () => respond(undefined, 'This client does not implement the requested interaction.'));
            }
            card.append(actions); this.approvals.append(card);
        }
    }

    private async reply(id: RpcId, result?: unknown, error?: string): Promise<void> {
        try { await this.bridge.respond(id, result, error); this.requests.delete(id); this.renderRequests(); this.renderThreadList(); this.updateComposer(); }
        catch (failure) { this.setNotice(failure); }
    }

    private setNotice(error: unknown): void { this.notice.textContent = error instanceof Error ? error.message : String(error); }
    private updateComposer(): void {
        const nativeId = this.currentNativeThread;
        const view = nativeId ? this.getConversation(nativeId) : undefined;
        const pending = [...this.sharedTurns.values()].find(turn => turn.anchor === this.currentThread);
        const isSending = !!this.activeTab && this.sending.has(this.activeTab.id) || !!pending?.saving, active = this.hasActivity;
        const connected = this.runtime === 'agy' ? this.agyConnected : this.connected;
        const ready = this.runtime === 'agy' ? !!this.models.length : this.connected && this.accountReady;
        this.status.textContent = this.transitioning ? tr('切换项目', 'Switching project') : this.requests.size ? tr('待确认', 'Approval') : active ? tr('运行中', 'Running') : connected ? tr('已连接', 'Connected') : ready ? tr('可用', 'Available') : tr('未连接', 'Offline');
        this.status.classList.toggle('is-connected', connected || ready);
        this.loginButton.hidden = this.runtime === 'agy' || !this.connected || this.accountReady;
        this.picker.update({ runtime: this.runtime, provider: this.provider, model: this.model, effort: this.effort, providers: this.providerChoices(), models: this.models, loading: this.modelLoading || this.catalogJobs.size > 0, disabled: !this.project || this.transitioning || isSending || !!view?.busy, hasThread: !!this.currentThread });
        this.quota.setRuntime(this.runtime, !!this.project && !this.transitioning && ready);
        this.stopButton.hidden = !view?.busy;
        const sendLabel = isSending ? tr('发送中', 'Sending') : view?.busy && this.runtime === 'codex' ? tr('补充', 'Steer') : tr('发送', 'Send');
        this.sendButton.title = sendLabel; this.sendButton.setAttribute('aria-label', sendLabel);
        this.sendButton.replaceChildren(isSending ? node('span', '', '…') : readerIcon('arrow-up', 18));
        this.sendButton.hidden = !!view?.busy && this.runtime === 'agy';
        this.sendButton.disabled = !this.project || this.transitioning || this.modelLoading || !this.model || !ready || isSending || !this.editor.value.trim() && !this.refs.length || !!view?.busy && !view.turnId;
        const usage = view?.usage;
        const lanes = this.currentThread ? this.shared.summaries.get(this.currentThread)?.lanes : undefined;
        const laneUsage = (lanes || []).flatMap(lane => {
            const usage = this.conversations.get(lane.id)?.usage || this.navigation.layout.usage?.[lane.id];
            return usage ? [{ lane, usage, formatted: formatSessionUsage(usage) }] : [];
        });
        this.tokenUsage.hidden = !usage && !laneUsage.length;
        if (usage || laneUsage.length) {
            const formatted = usage && formatSessionUsage(usage);
            const total: SessionTokenCounts = {};
            if (lanes && lanes.length > 1 && laneUsage.length === lanes.length) {
                for (const key of ['input', 'output', 'tokens'] as const) {
                    if (laneUsage.every(({ usage }) => usage.total?.[key] !== undefined)) total[key] = laneUsage.reduce((sum, { usage }) => sum + usage.total![key]!, 0);
                }
            }
            const aggregate = Object.keys(total).length ? formatSessionUsage({ last: {}, total }).label : undefined;
            this.tokenUsage.textContent = aggregate ? 'Σ ' + aggregate : formatted?.label || tr('会话消耗', 'Session usage');
            this.tokenUsage.title = laneUsage.length > 1 ? laneUsage.map(({ lane, formatted }) => (lane.runtime === 'agy' ? 'AGY' : lane.provider || 'Codex') + '\n' + formatted.title).join('\n\n') : formatted?.title || laneUsage[0].formatted.title;
        }
        this.host.activityChanged(active, this.requests.size);
    }
}
