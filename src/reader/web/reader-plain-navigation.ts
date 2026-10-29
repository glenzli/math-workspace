import type { ReaderPage } from './formal-renderer';
import { readerIcon } from './reader-icons';
interface Entry { path: string; name: string; directory: boolean }
interface Host {
    context(): { project?: string; token?: string; language: 'zh' | 'en'; pages: ReaderPage[]; currentPath: string };
    request(route: string, init?: RequestInit): Promise<Response>;
    open(filePath: string): Promise<void>;
    report(message: string): void;
}

/** Directory names are loaded per expanded branch; document contents remain on demand. */
export class ReaderPlainNavigation {
    private project?: string;
    private token?: string;
    private revealedPath?: string;
    private branches = new Map<string, Entry[]>();
    private expanded = new Set<string>();
    private requests = new Map<string, AbortController>();
    private errors = new Map<string, string>();
    private generation = 0;
    private query = '';
    constructor(private container: HTMLElement, private host: Host) {}
    private t(zh: string, en: string): string { return this.host.context().language === 'en' ? en : zh; }
    reset(): void {
        ++this.generation;
        for (const request of this.requests.values()) request.abort();
        this.requests.clear(); this.branches.clear(); this.expanded.clear(); this.errors.clear();
        this.project = this.token = this.revealedPath = undefined; this.query = '';
    }
    render(query = ''): void {
        const context = this.host.context();
        if (context.project !== this.project || context.token !== this.token) {
            this.reset(); this.project = context.project; this.token = context.token;
        }
        this.query = query;
        if (this.revealedPath !== context.currentPath) {
            this.revealedPath = context.currentPath;
            const parts = context.currentPath.split('/').slice(0, -1);
            for (let depth = 1; depth <= parts.length; depth++) this.expanded.add(parts.slice(0, depth).join('/'));
        }
        const focused = this.container.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.readingPath : undefined;
        this.container.replaceChildren();
        const header = document.createElement('div'); header.className = 'reader-reading-header';
        const heading = document.createElement('h2'); heading.textContent = this.t('文件', 'Files');
        const refresh = document.createElement('button'); refresh.type = 'button'; refresh.className = 'reader-reading-browse';
        refresh.title = this.t('刷新文件树', 'Refresh file tree'); refresh.setAttribute('aria-label', refresh.title);
        refresh.append(readerIcon('reload', 14));
        refresh.addEventListener('click', () => { const expanded = new Set(this.expanded), query = this.query; this.reset(); this.project = context.project; this.token = context.token; this.expanded = expanded; this.render(query); });
        header.append(heading, refresh); this.container.append(header);
        const tree = document.createElement('ul'); tree.className = 'reader-reading-tree'; tree.setAttribute('aria-label', this.t('文件树', 'File tree'));
        this.container.append(tree); this.renderBranch('', tree);
        if (focused !== undefined) this.row(focused)?.focus();
    }
    private row(filePath: string): HTMLButtonElement | undefined {
        return Array.from(this.container.querySelectorAll<HTMLButtonElement>('.reader-reading-row')).find(row => row.dataset.readingPath === filePath);
    }
    private message(parent: HTMLElement, text: string): void {
        const item = document.createElement('li'); item.className = 'reader-reading-message'; item.textContent = text; parent.append(item);
    }
    private renderBranch(directory: string, parent: HTMLElement): void {
        const entries = this.branches.get(directory);
        if (!entries) {
            const error = this.errors.get(directory);
            if (error) {
                this.message(parent, this.t('目录暂时无法加载', 'Folder could not be loaded'));
                const item = document.createElement('li'), retry = document.createElement('button');
                retry.type = 'button'; retry.className = 'reader-reading-retry'; retry.textContent = this.t('重试', 'Retry'); retry.title = error;
                retry.addEventListener('click', () => { this.errors.delete(directory); void this.load(directory); }); item.append(retry); parent.append(item);
            } else {
                this.message(parent, this.t('正在加载…', 'Loading…'));
                if (this.project && this.token) void this.load(directory);
            }
            return;
        }
        const needle = this.query.trim().toLowerCase();
        const visible = entries.filter(entry => entry.directory || !needle || (entry.name + ' ' + entry.path).toLowerCase().includes(needle));
        if (!visible.length) this.message(parent, needle ? this.t('没有匹配的文档', 'No matching documents') : this.t('没有 Markdown 文档', 'No Markdown documents'));
        for (const entry of visible) {
            const item = document.createElement('li'), button = document.createElement('button');
            button.type = 'button'; button.className = 'reader-nav-page reader-reading-row'; button.dataset.readingPath = entry.path; button.title = entry.path;
            const open = entry.directory && this.expanded.has(entry.path);
            const chevron = document.createElement('span'); chevron.className = 'reader-reading-chevron';
            if (entry.directory) chevron.append(readerIcon(open ? 'chevron-down' : 'chevron-right', 12));
            const label = document.createElement('span'); label.className = 'reader-reading-label'; label.textContent = entry.name;
            button.append(chevron, readerIcon(entry.directory ? open ? 'folder-open' : 'folder' : 'file', 15), label);
            if (entry.directory) {
                button.setAttribute('aria-expanded', String(open));
                button.setAttribute('aria-controls', 'reader-reading-group-' + encodeURIComponent(entry.path));
            } else {
                button.dataset.pagePath = entry.path;
                const active = entry.path === this.host.context().currentPath;
                button.classList.toggle('is-active', active);
                if (active) button.setAttribute('aria-current', 'page');
            }
            button.addEventListener('click', () => {
                if (entry.directory) { this.toggle(entry.path); this.row(entry.path)?.focus(); }
                else void this.host.open(entry.path).catch(error => this.host.report(String(error.message || error)));
            });
            button.addEventListener('keydown', event => {
                if (event.key === 'ArrowRight' && entry.directory && !open || event.key === 'ArrowLeft' && open) {
                    event.preventDefault(); this.toggle(entry.path); this.row(entry.path)?.focus();
                } else if (event.key === 'ArrowLeft') {
                    event.preventDefault(); this.row(entry.path.split('/').slice(0, -1).join('/'))?.focus();
                } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
                    event.preventDefault();
                    const rows = Array.from(this.container.querySelectorAll<HTMLButtonElement>('.reader-reading-row')), index = rows.indexOf(button);
                    rows[event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
                }
            });
            item.append(button); parent.append(item);
            if (entry.directory) {
                const children = document.createElement('ul'); children.id = 'reader-reading-group-' + encodeURIComponent(entry.path);
                children.className = 'reader-reading-children'; children.hidden = !open; item.append(children);
                if (open) this.renderBranch(entry.path, children);
            }
        }
    }
    private toggle(directory: string): void {
        if (this.expanded.has(directory)) this.expanded.delete(directory); else this.expanded.add(directory);
        this.render(this.query);
    }
    private async load(directory: string): Promise<void> {
        if (this.requests.has(directory)) return;
        const abort = new AbortController(), generation = this.generation, context = this.host.context();
        this.requests.set(directory, abort);
        const current = () => !abort.signal.aborted && generation === this.generation && context.project === this.host.context().project && context.token === this.host.context().token;
        try {
            const response = await this.host.request('/api/reading/directory?path=' + encodeURIComponent(directory), { signal: abort.signal,
                headers: { 'x-math-workspace-token': context.token || '', 'x-math-workspace-project': context.project || '' } });
            if (!response.ok) throw new Error(await response.text());
            const result = await response.json();
            if (!current()) return;
            if (result.directory !== directory || !Array.isArray(result.entries)) throw new Error('The reading folder changed.');
            this.branches.set(directory, result.entries); this.errors.delete(directory);
        } catch (error) {
            if (current()) this.errors.set(directory, error instanceof Error ? error.message : String(error));
        } finally {
            if (current()) { this.requests.delete(directory); this.render(this.query); }
        }
    }
}
