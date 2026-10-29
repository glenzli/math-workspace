import type { ReaderPage } from './formal-renderer';
interface Entry { path: string; name: string; directory: boolean }
interface Host {
    context(): { project?: string; token?: string; language: 'zh' | 'en'; pages: ReaderPage[]; currentPath: string };
    request(route: string, init?: RequestInit): Promise<Response>;
    open(filePath: string): Promise<void>;
    report(message: string): void;
}

/** A directory is listed only after a browsing gesture, without reading its Markdown contents. */
export class ReaderPlainNavigation {
    private project?: string;
    private directory?: string;
    private entries: Entry[] = [];
    private generation = 0;
    private abort?: AbortController;
    constructor(private container: HTMLElement, private host: Host) {}
    private t(zh: string, en: string): string { return this.host.context().language === 'en' ? en : zh; }
    reset(): void { ++this.generation; this.abort?.abort(); this.project = undefined; this.directory = undefined; this.entries = []; }
    render(query = ''): void {
        const context = this.host.context();
        if (context.project !== this.project) { this.reset(); this.project = context.project; }
        this.container.replaceChildren();
        const browse = document.createElement('button'); browse.type = 'button'; browse.className = 'reader-reading-browse';
        browse.textContent = this.t('浏览文件夹', 'Browse folder'); browse.addEventListener('click', () => void this.browse('')); this.container.append(browse);
        const heading = document.createElement('h2'); heading.textContent = this.directory === undefined ? this.t('已打开的文档', 'Open documents') : this.directory || context.pages[0]?.filePath.split('/').slice(0, -1).join('/') || this.t('文件夹', 'Folder');
        this.container.append(heading);
        const entries: Entry[] = this.directory === undefined ? context.pages.map(page => ({ path: page.filePath, name: page.title, directory: false })) : this.entries;
        if (this.directory) {
            const parent = this.directory.split('/').slice(0, -1).join('/');
            const up = document.createElement('button'); up.type = 'button'; up.className = 'reader-nav-page'; up.textContent = this.t('↑ 上级文件夹', '↑ Parent folder'); up.addEventListener('click', () => void this.browse(parent)); this.container.append(up);
        }
        for (const entry of entries.filter(item => !query || (item.name + ' ' + item.path).toLowerCase().includes(query.toLowerCase()))) {
            const button = document.createElement('button'); button.type = 'button'; button.className = 'reader-nav-page';
            button.textContent = (entry.directory ? '▸ ' : '') + entry.name; button.classList.toggle('is-active', !entry.directory && entry.path === context.currentPath);
            if (!entry.directory) button.dataset.pagePath = entry.path;
            button.addEventListener('click', () => { if (entry.directory) void this.browse(entry.path); else void this.host.open(entry.path).catch(error => this.host.report(String(error.message || error))); });
            this.container.append(button);
        }
    }
    private async browse(directory: string): Promise<void> {
        this.abort?.abort(); const abort = this.abort = new AbortController(), generation = ++this.generation;
        const context = this.host.context();
        try {
            const response = await this.host.request('/api/reading/directory?path=' + encodeURIComponent(directory), { signal: abort.signal,
                headers: { 'x-math-workspace-token': context.token || '', 'x-math-workspace-project': context.project || '' } });
            if (!response.ok) throw new Error(await response.text());
            const result = await response.json();
            if (abort.signal.aborted || generation !== this.generation || context.project !== this.host.context().project || context.token !== this.host.context().token) return;
            this.directory = result.directory; this.entries = result.entries; this.render();
        } catch (error) { if (!abort.signal.aborted && generation === this.generation) this.host.report(error instanceof Error ? error.message : String(error)); }
    }
}
