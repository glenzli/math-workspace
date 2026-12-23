import type { DesktopBridge, DesktopLayout, DesktopLayoutPatch, DesktopMode, DesktopProjectView } from '../../desktop/bridge-contract';
import type { ReaderPage } from './formal-renderer';
import { readerIcon, type ReaderIconName } from './reader-icons';
import { readerPreferences } from './reader-preferences';
import { DesktopAgentPanel } from './desktop-agent';
import { DesktopSeminar } from './desktop-seminar';
import { SEMINAR_SOURCE_LIMIT, type SeminarSource } from '../../desktop/seminar';
import { DesktopLeanAiReview } from './desktop-lean-ai-review';
import type { LeanReviewContext } from './desktop-lean-review-job';
import { desktopReferenceEvent } from './reader-host';
import type { ReaderReferenceContent } from './reader-references';
import './desktop-workbench.css';

export interface DesktopReaderSnapshot {
    rootPath?: string;
    rootName?: string;
    projectId?: string;
    available: boolean;
    readingOnly: boolean;
    currentPath?: string;
    pages: ReaderPage[];
    revision?: number;
    scrollTop: number;
}

export interface DesktopReaderHost {
    snapshot(): DesktopReaderSnapshot;
    leanReviewContext(): LeanReviewContext | undefined;
    openPage(path: string, scroll?: number, line?: number, anchor?: string): Promise<void>;
    switchMode(mode: DesktopMode, view: DesktopProjectView): void | Promise<void>;
    pickProject(): Promise<void>;
    openRecentProject(id: string): Promise<void>;
    closeProject(): Promise<void>;
    listRecentProjects(): Promise<Array<{ id: string; rootName: string; openedAt: string }>>;
    search(): void;
    scrollTo(top: number): void;
}

const MODES: Array<{ mode: DesktopMode; zh: string; en: string; icon: ReaderIconName }> = [
    { mode: 'manuscript', zh: '书稿', en: 'Manuscript', icon: 'reference-tools' },
    { mode: 'drafts', zh: '草稿箱', en: 'Drafts', icon: 'folder' },
    { mode: 'lean', zh: 'Lean', en: 'Lean', icon: 'lean-compare' },
    { mode: 'revision', zh: '修订', en: 'Revisions', icon: 'compare' },
    { mode: 'publication', zh: '版本与出版', en: 'Publication', icon: 'publication' },
    { mode: 'seminar', zh: '研讨', en: 'Seminar', icon: 'seminar' }
];

function tr(zh: string, en: string): string { return readerPreferences.snapshot().language === 'en' ? en : zh; }
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const value = document.createElement(tag); if (className) value.className = className; if (text) value.textContent = text; return value;
}
function button(label: string, icon: ReaderIconName, action: () => void, className = 'desktop-icon-button'): HTMLButtonElement {
    const value = element('button', className); value.type = 'button';
    value.setAttribute('aria-label', label); value.title = label; value.append(readerIcon(icon));
    value.addEventListener('click', action); return value;
}

/** Workbench windows own navigation and layout; mathematical content remains in Reader. */
export class DesktopWorkbench {
    private readonly shell = element('div', 'desktop-workbench');
    private readonly modes = element('nav', 'desktop-modes');
    private readonly documentTabs = element('nav', 'desktop-document-tabs');
    private readonly projectName = element('span', 'desktop-project-name');
    private readonly statusPath = element('span', 'desktop-status-path');
    private readonly statusVersion = element('span', 'desktop-status-version');
    private readonly chatButton: HTMLButtonElement;
    private readonly projectTrigger: HTMLButtonElement;
    private readonly projectControl = element('div', 'desktop-project-control');
    private readerTools?: HTMLElement;
    private launcherSettings?: HTMLButtonElement;
    private generalSearch?: HTMLButtonElement;
    private projectMenu?: HTMLElement;
    private readonly body = element('div', 'desktop-workbench-body');
    private readonly splitter = element('div', 'desktop-pane-splitter');
    private readonly agent: DesktopAgentPanel;
    private readonly temporaryThreads = new Set<string>();
    private readonly temporaryDiscussionThreads = new Set<string>();
    readonly leanAiReview: DesktopLeanAiReview;
    readonly seminar: DesktopSeminar;
    readonly seminarSourceLimit = SEMINAR_SOURCE_LIMIT;
    private seminarChatOpen = false;
    private temporaryAgent?: DesktopAgentPanel;
    private temporaryDialog?: HTMLDialogElement;
    private temporaryClosing = false;
    private layout: DesktopLayout = { projects: {}, chatOpen: true, chatWidth: 385 };
    private project = '';
    private view: DesktopProjectView = { tabs: [], mode: 'manuscript' };
    private snapshot?: DesktopReaderSnapshot;
    private restore?: { path?: string; scroll?: number; mode: DesktopMode };
    private saveTimer = 0;
    private scrollTimer = 0;
    private modeChange = 0;
    private activity = false;
    private approvalCount = 0;
    private projectChanging = false;
    private pendingModeRestore?: DesktopMode;
    private saveChain: Promise<void> = Promise.resolve();

    constructor(private readonly reader: HTMLElement, private readonly host: DesktopReaderHost, private readonly bridge: DesktopBridge) {
        this.chatButton = button(tr('AI 会话', 'AI conversation'), 'quote', () => this.toggleChat(), 'desktop-header-action desktop-chat-toggle');
        this.projectTrigger = button(tr('项目', 'Project'), 'folder-open', () => { void this.toggleProjectMenu(); }, 'desktop-project-trigger');
        this.agent = new DesktopAgentPanel(bridge, {
            sessionsChanged: sessions => {
                this.view.sessions = sessions;
                this.view.threadId = sessions.tabs.find(tab => tab.id === sessions.activeTabId)?.threadId;
                if (this.project) void this.flushLayout();
            },
            openSource: (path, line, anchor) => { void this.openSource(path, line, anchor); },
            activityChanged: (active, approvals) => { this.activity = active; this.approvalCount = approvals; this.renderChatButton(); }
        }, { temporaryThreads: this.temporaryThreads });
        this.leanAiReview = new DesktopLeanAiReview(bridge, this.temporaryThreads, {
            context: () => this.projectChanging ? undefined : host.leanReviewContext(),
            preferenceChanged: preference => { this.layout.leanReviewModel = preference; void this.persist({ leanReviewModel: preference }); },
            openReference: (path, line) => { void this.openSource(path, line); }
        });
        this.seminar = new DesktopSeminar(bridge, this.temporaryThreads, () => this.projectChanging ? undefined : host.leanReviewContext(),
            (path, line) => { void this.openSource(path, line); });
        this.build();
    }

    get mode(): DesktopMode { return this.view.mode || 'manuscript'; }

    draftGroupCollapsed(key: string): boolean { return this.view.collapsedDraftGroups?.includes(key) || false; }

    setDraftGroupCollapsed(key: string, collapsed: boolean): void {
        const groups = new Set(this.view.collapsedDraftGroups || []);
        if (collapsed) groups.add(key); else groups.delete(key);
        this.view.collapsedDraftGroups = [...groups]; this.scheduleSave();
    }

    async initialize(): Promise<void> {
        try {
            const stored = await this.bridge.loadLayout();
            this.layout = { projects: {}, chatOpen: true, chatWidth: 385, ...stored };
        } catch { /* Use the initial local layout. */ }
        if (this.layout.preferences) {
            readerPreferences.setLanguage(this.layout.preferences.language);
            readerPreferences.setTheme(this.layout.preferences.theme);
        }
        this.leanAiReview.initialize(this.layout.leanReviewModel);
        this.applyChatLayout();
    }

    private build(): void {
        document.documentElement.classList.add('desktop-reader');
        document.documentElement.dataset.desktopPlatform = this.bridge.platform;
        const header = element('header', 'desktop-workbench-header');
        header.setAttribute('data-tauri-drag-region', '');
        this.projectTrigger.append(this.projectName, readerIcon('chevron-down', 13));
        this.projectTrigger.setAttribute('aria-haspopup', 'dialog'); this.projectTrigger.setAttribute('aria-expanded', 'false');
        this.projectControl.append(this.projectTrigger);
        const actions = element('div', 'desktop-header-actions');
        this.readerTools = this.reader.querySelector<HTMLElement>('.reader-tools') || undefined;
        if (this.readerTools) actions.append(this.readerTools);
        this.generalSearch = button(tr('搜索', 'Search'), 'search', () => this.host.search(), 'desktop-header-action');
        this.launcherSettings = button(tr('设置', 'Settings'), 'settings', () => this.showSettings(), 'desktop-header-action');
        actions.append(this.generalSearch, this.chatButton, this.launcherSettings);
        header.append(this.projectControl, this.modes, actions);
        const workspace = element('section', 'desktop-workspace');
        const readerHost = element('div', 'desktop-reader-host');
        const readerShell = this.reader.querySelector<HTMLElement>('.reader-shell')!;
        readerHost.append(readerShell); workspace.append(this.documentTabs, readerHost);
        this.splitter.setAttribute('role', 'separator'); this.splitter.setAttribute('aria-orientation', 'vertical');
        this.body.append(workspace, this.splitter, this.agent.element);
        const status = element('footer', 'desktop-statusbar');
        status.append(this.statusPath, this.statusVersion);
        this.shell.append(header, this.body, status);
        this.reader.append(this.shell);
        this.splitter.addEventListener('pointerdown', event => this.resizeChat(event));
        this.bridge.onWindowCloseBlocked(() => {
            if (this.seminar.busy) { void this.selectMode('seminar'); return; }
            if (this.leanAiReview.busy) { void this.selectMode('lean'); return; }
            if (this.temporaryAgent?.hasActivity && this.temporaryDialog?.open) { this.temporaryAgent.showWindowBusy(); return; }
            this.setChatOpen(true); this.applyChatLayout(); this.agent.showWindowBusy();
        });
        window.addEventListener(desktopReferenceEvent, event => {
            const refs = (event as CustomEvent<ReaderReferenceContent[]>).detail;
            if (!Array.isArray(refs)) return;
            this.setChatOpen(true); this.applyChatLayout(); this.agent.addReferences(refs); this.scheduleSave();
        });
        this.reader.querySelector('#reader-main')?.addEventListener('scroll', () => {
            if (this.mode !== 'manuscript' && this.mode !== 'drafts') return;
            window.clearTimeout(this.scrollTimer);
            this.scrollTimer = window.setTimeout(() => {
                const snapshot = this.host.snapshot(), tab = this.view.tabs.find(item => item.path === snapshot.currentPath);
                if (tab) { tab.scroll = snapshot.scrollTop; this.scheduleSave(); }
            }, 120);
        }, { passive: true });
        window.addEventListener('pagehide', () => { this.captureScroll(); void this.flushLayout(); });
        document.addEventListener('pointerdown', event => { if (this.projectMenu && !this.projectControl.contains(event.target as Node)) this.closeProjectMenu(); });
        window.addEventListener('keydown', event => {
            if (event.key === 'Escape' && this.temporaryDialog?.open && this.temporaryDialog.contains(document.activeElement)) {
                event.preventDefault(); void this.closeTemporaryDiscussion(); return;
            }
            if (event.key === 'Escape' && this.projectMenu) { this.closeProjectMenu(); return; }
            if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
            const index = Number(event.key);
            if (index >= 1 && index <= MODES.length && !event.shiftKey) { event.preventDefault(); void this.selectMode(MODES[index - 1].mode); }
            const key = event.key.toLowerCase();
            if (key === 'k' && !event.shiftKey && this.project) { event.preventDefault(); this.host.search(); }
            if (key === 'o' && !event.shiftKey) { event.preventDefault(); void this.changeProject(() => this.host.pickProject()); }
            if (key === 'n' && event.shiftKey) { event.preventDefault(); void this.newWindow(); }
            if (key === 't' && !event.shiftKey && this.project) { event.preventDefault(); this.setChatOpen(true); this.applyChatLayout(); this.agent.openNewTab(); }
        });
        readerPreferences.subscribe(() => {
            const current = readerPreferences.snapshot();
            this.layout.preferences = { language: current.languagePreference, theme: current.themePreference };
            this.seminar.refreshLanguage(); this.render(); void this.persist({ preferences: this.layout.preferences });
        });
        this.render(); this.applyChatLayout();
    }

    async openSeminar(source: SeminarSource): Promise<void> {
        if (!this.project || this.projectChanging || this.snapshot?.readingOnly) return;
        await this.selectMode('seminar');
        if (this.mode === 'seminar') this.seminar.prepareSource(source);
    }

    openTemporaryDiscussion(references: ReaderReferenceContent[]): void {
        if (!this.project || !this.snapshot || this.projectChanging || this.temporaryClosing || !references.length) return;
        if (!this.temporaryAgent) {
            const dialog = this.temporaryDialog = element('dialog', 'desktop-temporary-dialog');
            dialog.setAttribute('aria-label', tr('临时讨论', 'Temporary discussion'));
            this.temporaryAgent = new DesktopAgentPanel(this.bridge, {
                sessionsChanged: sessions => {
                    const tab = sessions.tabs.find(tab => tab.id === sessions.activeTabId);
                    if (!tab?.model) return;
                    const preference = { runtime: tab.runtime, provider: tab.provider, model: tab.model, effort: tab.effort };
                    if (JSON.stringify(preference) === JSON.stringify(this.layout.temporaryModel)) return;
                    this.layout.temporaryModel = preference;
                    void this.persist({ temporaryModel: preference });
                },
                openSource: (path, line, anchor) => { void this.openSource(path, line, anchor); },
                activityChanged: () => {}
            }, { temporary: true, temporaryThreads: this.temporaryThreads, ownedThreads: this.temporaryDiscussionThreads, closeTemporary: () => { void this.closeTemporaryDiscussion(); } });
            dialog.append(this.temporaryAgent.element);
            dialog.addEventListener('cancel', event => { event.preventDefault(); void this.closeTemporaryDiscussion(); });
            this.shell.append(dialog);
        }
        if (!this.temporaryDialog!.open) {
            const state = this.snapshot;
            const tab = { id: crypto.randomUUID(), ...this.layout.temporaryModel };
            this.temporaryAgent.setProject({ root: this.project, id: state.projectId, name: state.rootName, path: state.currentPath, pages: state.pages },
                { tabs: [tab], activeTabId: tab.id, groups: [] });
            this.temporaryDialog!.show();
        } else this.temporaryAgent.setProject({ root: this.project, id: this.snapshot.projectId, name: this.snapshot.rootName, path: this.snapshot.currentPath, pages: this.snapshot.pages });
        this.temporaryAgent.addReferences(references);
    }

    private async closeTemporaryDiscussion(): Promise<boolean> {
        if (!this.temporaryDialog?.open || !this.temporaryAgent) return true;
        if (this.temporaryClosing) return false;
        this.temporaryClosing = true;
        try {
            if (!await this.temporaryAgent.discardTemporary()) return false;
            this.temporaryDialog.close();
            return true;
        } finally { this.temporaryClosing = false; }
    }

    /** Synchronize the active project and tab after Reader resolves its own source state. */
    sync(pageOpened = false): void {
        const snapshot = this.host.snapshot();
        this.snapshot = snapshot;
        const root = snapshot.available ? snapshot.rootPath || '' : '';
        if (root !== this.project) {
            const previous = this.project;
            if (this.temporaryDialog?.open) { this.temporaryDialog.close(); this.temporaryAgent?.setProject(undefined); this.temporaryDiscussionThreads.clear(); }
            if (previous) void this.persist({ project: { root: previous, view: this.view } });
            this.project = root;
            this.leanAiReview.bindProject(root);
            this.seminar.bindProject(root); this.seminarChatOpen = false;
            const saved = root ? this.layout.projects[root] : undefined;
            this.view = saved || { tabs: [], mode: 'manuscript' };
            this.view.tabs = Array.isArray(this.view.tabs) ? this.view.tabs.filter(tab => typeof tab.path === 'string' && snapshot.pages.some(page => page.filePath === tab.path)) : [];
            if (this.view.activePath && snapshot.pages.find(page => page.filePath === this.view.activePath)?.documentMode === 'draft') {
                this.view.draftPath ||= this.view.activePath;
                this.view.activePath = undefined;
            }
            const savedMode = snapshot.readingOnly ? 'manuscript' : saved?.mode || 'manuscript';
            const tab = this.view.tabs.find(item => item.path === (savedMode === 'drafts' ? saved?.draftPath : saved?.activePath));
            this.restore = root ? { path: tab?.path, scroll: tab?.scroll, mode: savedMode } : undefined;
            this.view.mode = 'manuscript';
            if (root) {
                this.layout.projects[root] = this.view; this.layout.lastProject = root;
                void this.persist({ lastProject: root });
            } else if (previous) void this.persist({ closedProject: previous });
            this.agent.setProject(root ? { root, name: snapshot.rootName || root, id: snapshot.projectId, path: snapshot.currentPath, pages: snapshot.pages } : undefined, this.view.sessions, this.view.threadId);
            this.applyChatLayout();
        } else if (root) this.agent.setProject({ root, name: snapshot.rootName || root, id: snapshot.projectId, path: snapshot.currentPath, pages: snapshot.pages });
        if (pageOpened && snapshot.currentPath && root) {
            const requested = this.restore; this.restore = undefined;
            if (requested?.path && requested.path !== snapshot.currentPath && snapshot.pages.some(page => page.filePath === requested.path)) {
                const expected = root;
                queueMicrotask(() => {
                    if (this.project !== expected) return;
                    void this.host.openPage(requested.path!, requested.scroll).then(() => {
                        if (this.project === expected && requested.mode !== 'manuscript') this.restoreMode(requested.mode);
                    });
                });
            } else {
                if (this.mode === 'manuscript' || this.mode === 'drafts') this.capturePage(snapshot);
                if (requested?.scroll) this.host.scrollTo(requested.scroll);
                if (requested?.mode && requested.mode !== 'manuscript') queueMicrotask(() => { this.restoreMode(requested.mode); });
            }
        }
        this.render(); this.scheduleSave();
    }

    private capturePage(snapshot: DesktopReaderSnapshot): void {
        if (!snapshot.currentPath) return;
        const page = snapshot.pages.find(item => item.filePath === snapshot.currentPath);
        const current = this.view.tabs.find(tab => tab.path === snapshot.currentPath);
        const title = page?.displayHeading || page?.title || snapshot.currentPath.split('/').pop() || snapshot.currentPath;
        if (current) current.title = title;
        else {
            if (this.view.tabs.length >= 30) this.view.tabs.shift();
            this.view.tabs.push({ path: snapshot.currentPath, title, scroll: 0 });
        }
        if (page?.documentMode === 'draft') this.view.draftPath = snapshot.currentPath;
        else this.view.activePath = snapshot.currentPath;
    }

    private captureScroll(): void {
        if (this.mode !== 'manuscript' && this.mode !== 'drafts') return;
        const state = this.host.snapshot(), tab = this.view.tabs.find(item => item.path === state.currentPath);
        if (tab) tab.scroll = state.scrollTop;
    }

    private restoreMode(mode: DesktopMode): void {
        if (this.projectChanging) this.pendingModeRestore = mode;
        else void this.selectMode(mode);
    }

    async selectMode(mode: DesktopMode, restoreManuscript = true): Promise<void> {
        if (!this.snapshot?.available || this.projectChanging || mode !== 'manuscript' && this.snapshot.readingOnly) return;
        const previous = this.mode;
        this.captureScroll();
        this.view.mode = mode;
        if (mode === 'seminar' || previous === 'seminar') this.applyChatLayout();
        const change = ++this.modeChange;
        this.render(); this.scheduleSave();
        try {
            await this.host.switchMode(mode, this.view);
            if ((mode === 'manuscript' || mode === 'drafts') && previous !== mode && restoreManuscript && change === this.modeChange) {
                const pages = this.host.snapshot().pages.filter(page => (page.documentMode === 'draft') === (mode === 'drafts'));
                const saved = mode === 'drafts' ? this.view.draftPath : this.view.activePath;
                const path = pages.find(page => page.filePath === saved)?.filePath || pages[0]?.filePath;
                const scroll = this.view.tabs.find(item => item.path === path)?.scroll || 0;
                if (path && this.host.snapshot().currentPath !== path) await this.host.openPage(path, scroll);
                else if (path) this.host.scrollTo(scroll);
            }
        }
        catch (error) { if (change === this.modeChange) this.statusPath.textContent = error instanceof Error ? error.message : String(error); }
    }

    /** Reader affordances such as a Lean marker can enter the corresponding work page. */
    enteredMode(mode: DesktopMode, id?: string, path?: string): void {
        this.captureScroll();
        const previous = this.mode;
        this.view.mode = mode;
        if (mode === 'seminar' || previous === 'seminar') this.applyChatLayout();
        if (mode === 'lean' && id) { this.view.leanId = id; this.view.leanPath = path; }
        this.render(); this.scheduleSave();
    }

    selectEdition(kind: 'archive' | 'publication'): void {
        this.view.editionView = kind;
        void this.selectMode('publication');
    }

    selectRevision(kind: 'changes' | 'propositions' | 'symbols'): void {
        this.view.revisionView = kind;
        void this.selectMode('revision');
    }

    private async openSource(path: string, line?: number, anchor?: string): Promise<void> {
        if (!this.snapshot?.pages.some(page => page.filePath === path)) {
            if (path.endsWith('.lean')) await this.selectMode('lean');
            return;
        }
        const page = this.snapshot.pages.find(item => item.filePath === path);
        this.captureScroll(); await this.selectMode(page?.documentMode === 'draft' ? 'drafts' : 'manuscript', false); await this.host.openPage(path, 0, line, anchor);
    }

    private render(): void {
        const snapshot = this.snapshot;
        document.documentElement.dataset.desktopMode = this.mode;
        document.documentElement.dataset.desktopRevisionView = this.view.revisionView || 'changes';
        this.projectName.textContent = snapshot?.rootName || tr('打开项目', 'Open project');
        this.projectName.title = snapshot?.rootPath || '';
        this.projectTrigger.disabled = this.projectChanging;
        this.projectTrigger.setAttribute('aria-label', tr('项目管理', 'Project management'));
        const manuscriptTools = !!snapshot?.available && (this.mode === 'manuscript' || this.mode === 'drafts' || this.mode === 'revision' && (this.view.revisionView || 'changes') === 'changes');
        if (this.readerTools) this.readerTools.hidden = !manuscriptTools;
        if (this.generalSearch) this.generalSearch.hidden = manuscriptTools || !snapshot?.available;
        this.modes.replaceChildren(...MODES.map(item => {
            const label = tr(item.zh, item.en), value = button(label, item.icon, () => { void this.selectMode(item.mode); }, 'desktop-mode-button');
            value.setAttribute('data-reader-tooltip', label); value.classList.toggle('is-active', this.mode === item.mode);
            value.setAttribute('aria-pressed', String(this.mode === item.mode));
            value.disabled = !snapshot?.available || this.projectChanging || item.mode !== 'manuscript' && snapshot.readingOnly;
            return value;
        }));
        this.documentTabs.replaceChildren();
        this.documentTabs.hidden = !['publication', 'revision'].includes(this.mode) || !snapshot?.available;
        if (this.mode === 'revision') for (const [key, zh, en] of [['changes', '修订变更', 'Changes'], ['propositions', '命题审阅', 'Proposition review'], ['symbols', '符号审计', 'Symbol audit']] as const) {
            const item = element('button', 'desktop-edition-tab', tr(zh, en)); item.type = 'button';
            const active = (this.view.revisionView || 'changes') === key;
            item.classList.toggle('is-active', active); item.setAttribute('aria-pressed', String(active));
            item.addEventListener('click', () => this.selectRevision(key));
            this.documentTabs.append(item);
        }
        if (this.mode === 'publication') for (const [key, zh, en] of [['archive', '原稿版本', 'Source versions'], ['publication', '版次与出版', 'Edition and publication']] as const) {
            const item = element('button', 'desktop-edition-tab', tr(zh, en)); item.type = 'button';
            item.classList.toggle('is-active', (this.view.editionView || 'publication') === key);
            item.addEventListener('click', () => { this.view.editionView = key; void this.selectMode('publication'); });
            this.documentTabs.append(item);
        }
        this.statusPath.textContent = this.mode === 'seminar' ? tr('项目研讨', 'Project seminar') : snapshot?.currentPath || snapshot?.rootPath || tr('本地工作区', 'Local workspace');
        this.statusVersion.textContent = snapshot?.available ? 'Math Workspace  ·  ' + tr('本地', 'Local') : 'Math Workspace';
        this.renderChatButton();
    }

    private get chatOpen(): boolean { return !!this.project && (this.mode === 'seminar' ? this.seminarChatOpen : (this.view.chatOpen ?? this.layout.chatOpen ?? true)); }
    private setChatOpen(value: boolean): void { if (this.mode === 'seminar') this.seminarChatOpen = value; else this.view.chatOpen = value; }

    private toggleChat(): void { this.setChatOpen(!this.chatOpen); this.applyChatLayout(); this.scheduleSave(); }
    private renderChatButton(): void {
        this.chatButton.classList.toggle('is-active', this.chatOpen);
        this.chatButton.classList.toggle('has-activity', this.activity || this.approvalCount > 0);
        this.chatButton.setAttribute('aria-pressed', String(this.chatOpen));
        this.chatButton.disabled = !this.project;
        this.chatButton.dataset.count = this.approvalCount ? String(this.approvalCount) : '';
    }

    private closeProjectMenu(): void {
        this.projectMenu?.remove(); this.projectMenu = undefined;
        this.projectTrigger.setAttribute('aria-expanded', 'false');
    }

    private async toggleProjectMenu(): Promise<void> {
        if (this.projectMenu) { this.closeProjectMenu(); return; }
        const menu = this.projectMenu = element('section', 'desktop-project-menu');
        menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-label', tr('项目管理', 'Project management'));
        this.projectTrigger.setAttribute('aria-expanded', 'true');
        const action = (label: string, icon: ReaderIconName, run: () => void) => {
            const item = button(label, icon, run, 'desktop-project-menu-action'); item.append(element('span', '', label)); return item;
        };
        if (this.project) {
            const current = element('div', 'desktop-project-menu-current');
            current.append(element('strong', '', this.snapshot?.rootName || this.project), element('span', '', this.project)); menu.append(current);
        }
        menu.append(action(tr('打开项目…', 'Open project…'), 'folder-open', () => { void this.changeProject(() => this.host.pickProject()); }),
            action(tr('新建项目窗口', 'New project window'), 'plus', () => { void this.newWindow(); }));
        const recent = element('div', 'desktop-project-menu-recent');
        recent.append(element('p', 'desktop-menu-muted', tr('正在读取最近项目…', 'Loading recent projects…')));
        menu.append(recent);
        if (this.project) menu.append(action(tr('关闭当前项目', 'Close current project'), 'x', () => { void this.changeProject(() => this.host.closeProject()); }));
        this.projectControl.append(menu);
        menu.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
        try {
            const projects = await this.host.listRecentProjects();
            if (this.projectMenu !== menu) return;
            recent.replaceChildren(element('div', 'desktop-project-menu-caption', tr('最近项目', 'Recent projects')));
            if (!projects.length) recent.append(element('p', 'desktop-menu-muted', tr('暂无最近项目', 'No recent projects')));
            for (const project of projects) {
                const item = action(project.rootName, 'folder', () => {
                    if (project.id === this.snapshot?.projectId) this.closeProjectMenu();
                    else void this.changeProject(() => this.host.openRecentProject(project.id));
                });
                item.classList.toggle('is-current', project.id === this.snapshot?.projectId);
                const date = new Date(project.openedAt);
                if (!Number.isNaN(date.getTime())) item.title = project.rootName + ' · ' + date.toLocaleDateString();
                recent.append(item);
            }
        } catch (error) {
            if (this.projectMenu === menu) recent.replaceChildren(element('p', 'desktop-menu-muted', error instanceof Error ? error.message : String(error)));
        }
    }

    private async changeProject(operation: () => Promise<void>): Promise<void> {
        if (this.projectChanging) return;
        if (this.seminar.busy) { this.closeProjectMenu(); void this.selectMode('seminar'); return; }
        if (this.leanAiReview.busy) { this.closeProjectMenu(); void this.selectMode('lean'); return; }
        if (this.temporaryDialog?.open && !await this.closeTemporaryDiscussion()) return;
        this.closeProjectMenu(); this.captureScroll(); this.projectChanging = true;
        this.agent.setTransitioning(true); this.render();
        let begun = false, failure = '';
        try {
            await this.flushLayout();
            await this.bridge.beginProjectChange(); begun = true;
            const latest = await this.bridge.loadLayout();
            this.layout.projects = { ...latest.projects, ...(this.project ? { [this.project]: this.view } : {}) };
            await operation();
        } catch (error) {
            failure = error instanceof Error ? error.message : String(error);
            if (failure.includes('running conversation or approval')) {
                this.setChatOpen(true); this.applyChatLayout(); this.agent.showWindowBusy();
                failure = tr('请先完成或中断当前项目的运行会话，也可以新建项目窗口。', 'Finish or interrupt running conversations, or open a new project window.');
            }
        } finally {
            if (begun) await this.bridge.endProjectChange().catch(error => { failure = String(error); });
            this.projectChanging = false; this.agent.setTransitioning(false); this.render();
            const mode = this.pendingModeRestore; this.pendingModeRestore = undefined;
            if (mode && this.project) void this.selectMode(mode);
            if (failure) this.statusPath.textContent = failure;
        }
    }

    private async newWindow(): Promise<void> {
        this.closeProjectMenu();
        try { await this.bridge.newProjectWindow(); }
        catch (error) { this.statusPath.textContent = error instanceof Error ? error.message : String(error); }
    }

    private showSettings(): void {
        const dialog = element('dialog', 'desktop-settings');
        const header = element('header'); header.append(element('h2', '', tr('设置', 'Settings')), button(tr('关闭', 'Close'), 'x', () => dialog.close()));
        const language = element('select'), theme = element('select');
        for (const [value, label] of [['auto', tr('自动', 'Automatic')], ['zh', '中文'], ['en', 'English']]) {
            const item = element('option', '', label); item.value = value; language.append(item);
        }
        for (const [value, label] of [['auto', tr('跟随系统', 'System')], ['light', tr('浅色', 'Light')], ['dark', tr('深色', 'Dark')]]) {
            const item = element('option', '', label); item.value = value; theme.append(item);
        }
        const current = readerPreferences.snapshot();
        language.value = current.languagePreference; theme.value = current.themePreference;
        language.addEventListener('change', () => readerPreferences.setLanguage(language.value as 'auto' | 'zh' | 'en'));
        theme.addEventListener('change', () => readerPreferences.setTheme(theme.value as 'auto' | 'light' | 'dark'));
        const row = (text: string, control: HTMLSelectElement) => { const label = element('label'); label.append(element('span', '', text), control); return label; };
        const ai = button(tr('AI 配置', 'AI settings'), 'settings', () => { dialog.close(); this.agent.showAiSettings(); }, 'desktop-settings-link');
        ai.append(element('span', '', tr('AI 配置', 'AI settings')), readerIcon('chevron-right', 14));
        dialog.append(header, row(tr('界面语言', 'Language'), language), row(tr('外观', 'Appearance'), theme), ai);
        document.body.append(dialog); dialog.addEventListener('close', () => dialog.remove()); dialog.showModal();
    }
    private applyChatLayout(): void {
        const width = Math.max(300, Math.min(660, Number(this.view.chatWidth ?? this.layout.chatWidth) || 385));
        this.shell.style.setProperty('--desktop-chat-width', width + 'px');
        this.body.classList.toggle('is-chat-hidden', !this.chatOpen);
        this.agent.element.hidden = !this.chatOpen; this.splitter.hidden = !this.chatOpen;
        this.renderChatButton();
    }
    private resizeChat(event: PointerEvent): void {
        if (event.button !== 0) return;
        event.preventDefault(); this.splitter.setPointerCapture(event.pointerId);
        const move = (next: PointerEvent) => {
            this.view.chatWidth = Math.max(300, Math.min(660, this.body.getBoundingClientRect().right - next.clientX));
            this.applyChatLayout();
        };
        const finish = () => { this.splitter.removeEventListener('pointermove', move); this.splitter.removeEventListener('pointerup', finish); this.splitter.removeEventListener('pointercancel', finish); this.scheduleSave(); };
        this.splitter.addEventListener('pointermove', move); this.splitter.addEventListener('pointerup', finish); this.splitter.addEventListener('pointercancel', finish);
    }
    private scheduleSave(): void {
        window.clearTimeout(this.saveTimer);
        if (this.project) this.saveTimer = window.setTimeout(() => { void this.flushLayout(); }, 180);
    }

    private persist(patch: DesktopLayoutPatch): Promise<void> {
        const snapshot = JSON.parse(JSON.stringify(patch)) as DesktopLayoutPatch;
        const write = this.saveChain.then(() => this.bridge.saveLayout(snapshot));
        this.saveChain = write.catch(error => { this.statusPath.textContent = error instanceof Error ? error.message : String(error); });
        return this.saveChain;
    }

    private flushLayout(): Promise<void> {
        window.clearTimeout(this.saveTimer);
        return this.project ? this.persist({ project: { root: this.project, view: this.view } }) : this.saveChain;
    }
}
