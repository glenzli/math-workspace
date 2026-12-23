import type { DesktopSessionGroup, DesktopSessionLayout, DesktopSessionTab, DesktopSessionUsage, SessionTokenCounts } from '../../desktop/bridge-contract';
import { readerIcon, type ReaderIconName } from './reader-icons';
import { readerPreferences } from './reader-preferences';

export interface SessionSummary {
    id: string;
    title: string;
    busy?: boolean;
    approvals?: number;
    runtime?: 'codex' | 'agy';
}

interface SessionNavigationHost {
    select(tab: DesktopSessionTab): void;
    changed(layout: DesktopSessionLayout): void;
    canClose(tab: DesktopSessionTab): boolean;
    closed(tab: DesktopSessionTab): void;
    search(query: string): void;
    more(): void;
    fork(): void;
}

function tr(zh: string, en: string): string { return readerPreferences.snapshot().language === 'en' ? en : zh; }
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text) result.textContent = text;
    return result;
}
function iconButton(icon: ReaderIconName, label: string, action: () => void): HTMLButtonElement {
    const result = element('button', 'desktop-icon-button'); result.type = 'button';
    result.title = label; result.setAttribute('aria-label', label); result.append(readerIcon(icon, 15)); result.addEventListener('click', action);
    return result;
}
function textButton(label: string, action: () => void, className = 'desktop-text-button'): HTMLButtonElement {
    const result = element('button', className, label); result.type = 'button'; result.addEventListener('click', action); return result;
}
function validId(value: unknown): value is string { return typeof value === 'string' && !!value && value.length <= 128; }
function name(value: unknown): string { return typeof value === 'string' ? value.trim().slice(0, 140) : ''; }
function newTab(threadId?: string, title?: string): DesktopSessionTab { return { id: crypto.randomUUID(), ...(threadId ? { threadId, title } : {}) }; }

function tokenCounts(value: unknown): SessionTokenCounts {
    const result: SessionTokenCounts = {};
    if (!value || typeof value !== 'object') return result;
    for (const key of ['input', 'output', 'cached', 'cachedWrite', 'reasoning', 'tokens'] as const) {
        const number = (value as SessionTokenCounts)[key];
        if (typeof number === 'number' && Number.isFinite(number) && number >= 0) result[key] = number;
    }
    return result;
}

export function normalizeSessionUsage(value: unknown): DesktopSessionUsage | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const usage = value as DesktopSessionUsage;
    const last = tokenCounts(usage.last), total = tokenCounts(usage.total);
    if (!Object.keys(last).length && !Object.keys(total).length) return undefined;
    return { last, ...(Object.keys(total).length ? { total } : {}),
        ...(Number.isFinite(usage.used) && usage.used! >= 0 ? { used: usage.used } : {}),
        ...(Number.isFinite(usage.window) && usage.window! > 0 ? { window: usage.window } : {}) };
}

export function normalizeSessionLayout(stored?: DesktopSessionLayout, legacyThreadId?: string): DesktopSessionLayout {
    const tabs: DesktopSessionTab[] = [], groups: DesktopSessionGroup[] = [];
    const ids = new Set<string>(), threads = new Set<string>();
    for (const tab of Array.isArray(stored?.tabs) ? stored.tabs : []) {
        if (!tab || !validId(tab.id) || ids.has(tab.id) || tab.threadId !== undefined && (!validId(tab.threadId) || threads.has(tab.threadId))) continue;
        ids.add(tab.id); if (tab.threadId) threads.add(tab.threadId);
        tabs.push({ id: tab.id, ...(tab.threadId ? { threadId: tab.threadId, title: name(tab.title) } : {}),
            ...(Number.isFinite(tab.scroll) ? { scroll: Math.max(0, tab.scroll!) } : {}),
            ...(validId(tab.provider) ? { provider: tab.provider } : {}), ...(validId(tab.model) ? { model: tab.model } : {}), ...(validId(tab.effort) ? { effort: tab.effort } : {}),
            ...(tab.runtime === 'agy' || tab.runtime === 'codex' ? { runtime: tab.runtime } : { runtime: tab.threadId?.startsWith('agy:') ? 'agy' as const : 'codex' as const }) });
    }
    if (!tabs.length) tabs.push(newTab(validId(legacyThreadId) ? legacyThreadId : undefined));
    const groupIds = new Set<string>(), assigned = new Set<string>();
    for (const group of Array.isArray(stored?.groups) ? stored.groups : []) {
        if (!group || !validId(group.id) || groupIds.has(group.id) || !name(group.name)) continue;
        groupIds.add(group.id);
        const members: DesktopSessionGroup['threads'] = [];
        for (const thread of Array.isArray(group.threads) ? group.threads : []) {
            if (!thread || !validId(thread.id) || assigned.has(thread.id)) continue;
            assigned.add(thread.id); members.push({ id: thread.id, title: name(thread.title) });
        }
        groups.push({ id: group.id, name: name(group.name), threads: members });
    }
    const usage: Record<string, DesktopSessionUsage> = {};
    for (const [id, value] of Object.entries(stored?.usage || {}).slice(-500)) {
        const normalized = normalizeSessionUsage(value);
        if (validId(id) && normalized) usage[id] = normalized;
    }
    return { tabs, activeTabId: tabs.find(tab => tab.id === stored?.activeTabId)?.id || tabs[0].id, groups, ...(Object.keys(usage).length ? { usage } : {}) };
}

/** Owns local project classifications and the open-view stack, independent of Codex thread storage. */
export class DesktopSessionNavigation {
    readonly tabs = element('nav', 'desktop-session-tabs');
    readonly library = element('section', 'desktop-session-library');
    private readonly list = element('div', 'desktop-session-library-list');
    private readonly form = element('div', 'desktop-session-group-editor');
    private readonly searchInput = element('input', 'desktop-session-search');
    private readonly heading = element('h3', '', '');
    private readonly create = iconButton('list-plus', '', () => this.editGroup());
    private readonly closeLibrary = iconButton('x', '', () => this.setLibraryOpen(false));
    private readonly moreButton = textButton('', () => this.host.more());
    private readonly newButton = iconButton('plus', '', () => this.openNew());
    private readonly forkButton = iconButton('copy', '', () => this.host.fork());
    private state = normalizeSessionLayout();
    private summaries = new Map<string, SessionSummary>();
    private resultIds: string[] = [];
    private query = '';
    private searchTimer = 0;
    private moving?: string;
    private collapsed = new Set<string>();
    private hasMore = false;
    private loading = false;
    private tabsSignature = '';
    private librarySignature = '';

    constructor(private readonly host: SessionNavigationHost) {
        this.tabs.setAttribute('role', 'tablist');
        this.library.hidden = true;
        const header = element('header', 'desktop-session-library-header');
        const controls = element('div', 'desktop-session-library-controls'); controls.append(this.create, this.closeLibrary);
        header.append(this.heading, controls);
        this.searchInput.type = 'search'; this.searchInput.autocomplete = 'off';
        this.searchInput.addEventListener('input', () => {
            this.query = this.searchInput.value.trim(); this.moving = undefined; this.renderLibrary();
            window.clearTimeout(this.searchTimer);
            this.searchTimer = window.setTimeout(() => this.host.search(this.query), 220);
        });
        this.library.append(header, this.searchInput, this.form, this.list, this.moreButton);
        this.library.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.stopPropagation(); this.setLibraryOpen(false); }
        });
        this.updateLocale(); this.renderTabs();
    }

    get current(): DesktopSessionTab { return this.state.tabs.find(tab => tab.id === this.state.activeTabId) || this.state.tabs[0]; }
    get layout(): DesktopSessionLayout { return this.state; }
    isOpen(id: string): boolean { return this.state.tabs.some(tab => tab.threadId === id); }

    rememberUsage(id: string, value: DesktopSessionUsage): void {
        const use = this.state.usage ||= {};
        if (JSON.stringify(use[id]) === JSON.stringify(value)) return;
        delete use[id]; use[id] = value;
        for (const stale of Object.keys(use).slice(0, Math.max(0, Object.keys(use).length - 500))) delete use[stale];
        this.host.changed(this.state);
    }

    setProject(layout?: DesktopSessionLayout, legacyThreadId?: string): void {
        window.clearTimeout(this.searchTimer);
        this.state = normalizeSessionLayout(layout, legacyThreadId);
        this.summaries.clear(); this.resultIds = []; this.query = ''; this.searchInput.value = '';
        this.moving = undefined; this.collapsed.clear(); this.hasMore = false; this.loading = false;
        this.form.replaceChildren(); this.setLibraryOpen(false);
        this.tabsSignature = ''; this.librarySignature = ''; this.renderTabs(); this.renderLibrary();
    }

    setSummaries(items: SessionSummary[], resultIds: string[], more: boolean, loading = false): void {
        this.summaries = new Map(items.map(item => [item.id, item]));
        this.resultIds = resultIds; this.hasMore = more; this.loading = loading;
        let changed = false;
        for (const tab of this.state.tabs) {
            const title = tab.threadId ? this.summaries.get(tab.threadId)?.title : undefined;
            if (title && tab.title !== title) { tab.title = title; changed = true; }
        }
        for (const group of this.state.groups) for (const thread of group.threads) {
            const title = this.summaries.get(thread.id)?.title;
            if (title && thread.title !== title) { thread.title = title; changed = true; }
        }
        if (changed) this.host.changed(this.state);
        this.renderTabs(); this.renderLibrary();
    }

    updateLocale(): void {
        this.heading.textContent = tr('项目会话', 'Project conversations');
        const label = (button: HTMLButtonElement, text: string) => { button.title = text; button.setAttribute('aria-label', text); };
        label(this.create, tr('新建分类', 'New category')); label(this.closeLibrary, tr('关闭会话管理', 'Close conversations'));
        label(this.newButton, tr('新会话 Tab', 'New conversation tab')); label(this.forkButton, tr('分叉会话', 'Fork conversation'));
        this.tabs.setAttribute('aria-label', tr('会话标签', 'Conversation tabs'));
        this.searchInput.placeholder = tr('搜索项目会话', 'Search project conversations'); this.searchInput.setAttribute('aria-label', this.searchInput.placeholder);
        this.tabsSignature = ''; this.librarySignature = ''; this.renderTabs(); this.renderLibrary();
    }

    toggleLibrary(): void { this.setLibraryOpen(!!this.library.hidden); }
    setLibraryOpen(open: boolean): void {
        this.library.hidden = !open;
        if (open) { this.renderLibrary(); this.searchInput.focus({ preventScroll: true }); }
    }

    openNew(selection?: Pick<DesktopSessionTab, 'runtime' | 'provider' | 'model'>): DesktopSessionTab {
        const tab = { ...newTab(), ...selection }; this.state.tabs.push(tab); this.activate(tab); return tab;
    }

    openThread(id: string, title?: string): DesktopSessionTab {
        let tab = this.state.tabs.find(item => item.threadId === id);
        if (!tab) { tab = newTab(id, title || this.summaries.get(id)?.title); this.state.tabs.push(tab); }
        this.activate(tab); this.setLibraryOpen(false); return tab;
    }

    attach(tab: DesktopSessionTab, id: string, title?: string): void {
        tab.threadId = id; tab.title = title;
        tab.runtime = id.startsWith('agy:') ? 'agy' : 'codex';
        this.changed();
    }

    private activate(tab: DesktopSessionTab): void {
        this.state.activeTabId = tab.id;
        this.host.select(tab); this.changed();
        this.tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    private close(tab: DesktopSessionTab): void {
        if (!this.host.canClose(tab)) return;
        const index = this.state.tabs.indexOf(tab); if (index < 0) return;
        this.state.tabs.splice(index, 1); this.host.closed(tab);
        if (!this.state.tabs.length) this.state.tabs.push(newTab());
        if (this.state.activeTabId === tab.id) this.activate(this.state.tabs[Math.min(index, this.state.tabs.length - 1)]);
        else this.changed();
    }

    private changed(): void { this.host.changed(this.state); this.renderTabs(); this.renderLibrary(); }

    private tabTitle(tab: DesktopSessionTab): string {
        return tab.threadId ? this.summaries.get(tab.threadId)?.title || tab.title || tr('研究会话', 'Conversation') : tr('新会话', 'New conversation');
    }

    private renderTabs(): void {
        const signature = JSON.stringify([this.state.tabs.map(tab => [tab.id, this.tabTitle(tab), tab.runtime, tab.threadId && this.summaries.get(tab.threadId)]), this.state.activeTabId, readerPreferences.snapshot().language]);
        if (signature === this.tabsSignature) return;
        this.tabsSignature = signature;
        const scroll = this.tabs.scrollLeft;
        this.tabs.replaceChildren();
        for (const tab of this.state.tabs) {
            const item = element('div', 'desktop-session-tab'); item.classList.toggle('is-active', tab.id === this.state.activeTabId);
            const summary = tab.threadId ? this.summaries.get(tab.threadId) : undefined;
            const title = this.tabTitle(tab);
            const open = textButton('', () => this.activate(tab), 'desktop-session-tab-open'); open.title = title; open.append(element('span', 'desktop-session-tab-label', title));
            if ((tab.runtime || (tab.threadId?.startsWith('agy:') ? 'agy' : 'codex')) === 'agy') open.prepend(element('span', 'desktop-runtime-mark', 'A'));
            open.setAttribute('role', 'tab'); open.setAttribute('aria-selected', String(tab.id === this.state.activeTabId));
            if (summary?.busy || summary?.approvals) {
                const dot = element('span', 'desktop-session-dot' + (summary.approvals ? ' needs-approval' : '')); dot.title = summary.approvals ? tr('待确认', 'Approval required') : tr('运行中', 'Running'); open.prepend(dot);
            }
            item.append(open, iconButton('x', tr('关闭会话 Tab', 'Close conversation tab') + ' · ' + title, () => this.close(tab)));
            this.tabs.append(item);
        }
        this.forkButton.disabled = !this.current.threadId || !!this.summaries.get(this.current.threadId)?.busy;
        this.tabs.append(this.newButton, this.forkButton); this.tabs.scrollLeft = scroll;
    }

    private editGroup(group?: DesktopSessionGroup): void {
        const field = element('input'); field.type = 'text'; field.maxLength = 80; field.value = group?.name || ''; field.placeholder = tr('分类名称', 'Category name'); field.setAttribute('aria-label', field.placeholder);
        const save = () => {
            const title = name(field.value); if (!title) { field.focus(); return; }
            if (group) group.name = title;
            else {
                const created = { id: crypto.randomUUID(), name: title, threads: [] };
                this.state.groups.push(created);
                if (this.moving) this.move(this.moving, created);
            }
            this.form.replaceChildren(); this.changed();
        };
        const cancel = () => this.form.replaceChildren();
        field.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); save(); } if (event.key === 'Escape') { event.stopPropagation(); cancel(); } });
        this.form.replaceChildren(field, textButton(tr('保存', 'Save'), save), iconButton('x', tr('取消', 'Cancel'), cancel)); field.focus();
    }

    private move(id: string, group?: DesktopSessionGroup): void {
        const previous = this.state.groups.flatMap(item => item.threads).find(item => item.id === id);
        for (const item of this.state.groups) item.threads = item.threads.filter(thread => thread.id !== id);
        if (group) group.threads.unshift({ id, title: this.summaries.get(id)?.title || previous?.title || id });
        this.moving = undefined; this.changed();
    }

    private renderRow(id: string, cachedTitle?: string): HTMLElement {
        const summary = this.summaries.get(id), title = summary?.title || cachedTitle || id;
        const entry = element('div', 'desktop-session-library-entry');
        const row = element('div', 'desktop-session-library-row'); row.classList.toggle('is-active', this.current.threadId === id);
        const open = textButton('', () => this.openThread(id, title), 'desktop-session-library-open'); open.title = title; open.append(element('span', 'desktop-session-tab-label', title));
        if ((summary?.runtime || (id.startsWith('agy:') ? 'agy' : 'codex')) === 'agy') open.prepend(element('span', 'desktop-runtime-mark', 'A'));
        if (summary?.busy || summary?.approvals) open.prepend(element('span', 'desktop-session-dot' + (summary.approvals ? ' needs-approval' : '')));
        else if (this.isOpen(id)) open.prepend(element('span', 'desktop-session-open-dot'));
        row.append(open, iconButton('folder', tr('移动到分类', 'Move to category') + ' · ' + title, () => { this.moving = this.moving === id ? undefined : id; this.renderLibrary(); }));
        entry.append(row);
        if (this.moving === id) {
            const menu = element('div', 'desktop-session-move-menu');
            menu.append(textButton(tr('未分类', 'Uncategorized'), () => this.move(id)));
            for (const group of this.state.groups) menu.append(textButton(group.name, () => this.move(id, group)));
            menu.append(textButton(tr('新建分类…', 'New category…'), () => this.editGroup())); entry.append(menu);
        }
        return entry;
    }

    private renderLibrary(): void {
        if (this.library.hidden) return;
        const signature = JSON.stringify([this.query, this.resultIds, [...this.summaries.values()], this.state.groups, this.state.activeTabId, this.state.tabs.map(tab => tab.threadId), this.moving, [...this.collapsed], this.hasMore, this.loading, readerPreferences.snapshot().language]);
        if (signature === this.librarySignature) return;
        this.librarySignature = signature;
        this.list.replaceChildren();
        const assigned = new Set(this.state.groups.flatMap(group => group.threads.map(thread => thread.id)));
        const matches = (id: string, title?: string) => !this.query || (this.summaries.get(id)?.title || title || '').toLocaleLowerCase().includes(this.query.toLocaleLowerCase());
        for (const group of this.state.groups) {
            const threads = group.threads.filter(item => matches(item.id, item.title));
            if (this.query && !threads.length) continue;
            const groupHeader = element('div', 'desktop-session-group-header');
            const toggle = textButton(group.name, () => { if (this.collapsed.has(group.id)) this.collapsed.delete(group.id); else this.collapsed.add(group.id); this.renderLibrary(); }, 'desktop-session-group-toggle');
            toggle.prepend(readerIcon(this.collapsed.has(group.id) ? 'chevron-right' : 'chevron-down', 13)); toggle.setAttribute('aria-expanded', String(!this.collapsed.has(group.id)));
            groupHeader.append(toggle, element('span', 'desktop-session-count', String(threads.length)), iconButton('marker-pen', tr('重命名分类', 'Rename category') + ' · ' + group.name, () => this.editGroup(group)), iconButton('trash', tr('删除分类，会话移至未分类', 'Remove category; keep conversations') + ' · ' + group.name, () => {
                this.state.groups = this.state.groups.filter(item => item.id !== group.id); this.changed();
            }));
            this.list.append(groupHeader);
            if (!this.collapsed.has(group.id) || this.query) for (const thread of threads) this.list.append(this.renderRow(thread.id, thread.title));
        }
        const ungrouped = this.resultIds.filter(id => !assigned.has(id) && matches(id));
        const openUngrouped = this.state.tabs.filter(tab => tab.threadId && !assigned.has(tab.threadId) && !ungrouped.includes(tab.threadId) && matches(tab.threadId, tab.title));
        if (ungrouped.length || openUngrouped.length || !this.state.groups.length) {
            this.list.append(element('div', 'desktop-session-ungrouped', tr('未分类', 'Uncategorized')));
            for (const tab of openUngrouped) this.list.append(this.renderRow(tab.threadId!, tab.title));
            for (const id of ungrouped) this.list.append(this.renderRow(id));
        }
        if (!this.list.querySelector('.desktop-session-library-row')) this.list.append(element('p', 'desktop-session-library-empty', this.loading ? tr('正在读取会话…', 'Loading conversations…') : tr('暂无匹配会话', 'No matching conversations')));
        this.moreButton.hidden = !this.hasMore; this.moreButton.disabled = this.loading;
        this.moreButton.textContent = this.loading ? tr('正在加载…', 'Loading…') : tr('加载更多会话', 'Load more conversations');
    }
}
