import { ReaderChangePreview, type ReaderChangePreviewHost } from './reader-change-preview';

interface Item {
    id: string; label: string; recordedAt: string; kind: 'milestone' | 'publication' | 'git-tag';
    contentHash?: string; available: boolean; saved: boolean; artifacts?: string[];
    source?: { profileId?: string; buildId?: string; tag?: string; commit?: string; sourceTag?: string; sourceCommit?: string; recordId?: string; doi?: string };
}
interface Host extends ReaderChangePreviewHost {
    article(): HTMLElement;
    saved(): Promise<void>;
    report(message: string): void;
}
/** Lazy history discovery and rendered snapshots share the existing draggable comparison window. */
export class ReaderDocumentHistory {
    private preview: ReaderChangePreview;
    private selected?: Item;
    private details?: HTMLDetailsElement;
    private list?: HTMLElement;
    private abort?: AbortController;
    private generation = 0;
    private identity = '';
    private data?: { sourceHash: string; items: Item[]; warnings: string[] };
    private busy = false;
    private limit = 20;
    constructor(private host: Host) {
        this.preview = new ReaderChangePreview({ ...host,
            context: () => { const context = host.context(); return context && this.selected ? { ...context, commit: this.selected.id } : undefined; },
            route: () => '/api/document-history/preview?path=' + encodeURIComponent(host.context()!.filePath) + '&id=' + encodeURIComponent(this.selected!.id),
            title: () => this.t('版本正文对比', 'Manuscript version comparison'),
            description: () => this.kind(this.selected!) + ' · ' + this.selected!.label
        });
    }
    private t(zh: string, en: string): string { return this.host.context()?.language === 'en' ? en : zh; }
    private contextId(): string { const c = this.host.context(); return JSON.stringify([c?.project, c?.token, c?.filePath, c?.sourceHash]); }
    private kind(item: Item): string { return item.kind === 'publication' ? this.t('已发布版本', 'Published edition') : item.kind === 'git-tag' ? this.t('Git tag · 发布情况未核实', 'Git tag · publication unverified') : this.t('旧手工里程碑', 'Legacy manual milestone'); }
    mount(container: HTMLElement): void {
        this.abort?.abort(); ++this.generation; this.data = undefined; this.busy = false; this.limit = 20;
        this.identity = this.contextId();
        const details = this.details = document.createElement('details'); details.className = 'reader-document-history';
        const summary = document.createElement('summary'); summary.textContent = this.t('里程碑与发布历史', 'Milestones and publication history');
        this.list = document.createElement('div'); this.list.className = 'reader-document-history-list'; details.append(summary, this.list); container.append(details);
        details.addEventListener('toggle', () => { if (details.open && !this.data) void this.read(); });
    }
    update(): void {
        if (this.identity !== this.contextId()) { this.abort?.abort(); ++this.generation; this.preview.close(false); this.data = undefined; }
        this.preview.update();
        if (this.details?.isConnected) {
            this.details.querySelector('summary')!.textContent = this.t('里程碑与发布历史', 'Milestones and publication history');
            if (this.data) this.render();
        }
    }
    closePreview(restore = false): void { this.preview.close(restore); }
    close(): void { this.abort?.abort(); ++this.generation; this.preview.close(false); }
    private headers(): Record<string, string> { const c = this.host.context()!; return { 'x-math-workspace-token': c.token, 'x-math-workspace-project': c.project }; }
    private button(label: string, action: () => void): HTMLButtonElement { const button = document.createElement('button'); button.type = 'button'; button.className = 'reader-symbol-audit-button'; button.textContent = label; button.disabled = this.busy; button.addEventListener('click', action); return button; }
    private async read(): Promise<void> {
        if (!this.list || !this.host.context()) return;
        this.abort?.abort(); const abort = this.abort = new AbortController(), generation = ++this.generation, identity = this.contextId(), list = this.list;
        list.textContent = this.t('正在查找本地历史与 Git tag…', 'Looking for local history and Git tags…');
        try {
            const response = await this.host.request('/api/document-history?path=' + encodeURIComponent(this.host.context()!.filePath), { signal: abort.signal, headers: this.headers(), cache: 'no-store' });
            if (!response.ok) throw new Error(this.t('无法读取历史，请刷新页面后重试。', 'Cannot read history. Refresh the page and retry.'));
            const data = await response.json();
            if (generation !== this.generation || identity !== this.contextId() || !list.isConnected || abort.signal.aborted) return;
            if (data.sourceHash !== this.host.context()?.sourceHash || data.filePath !== this.host.context()?.filePath) throw new Error(this.t('正文已变化，请刷新页面。', 'The manuscript changed. Refresh the page.'));
            this.data = data; this.render();
        } catch (error) { if (generation === this.generation && list.isConnected && !abort.signal.aborted) { list.textContent = error instanceof Error ? error.message : String(error); list.append(this.button(this.t('重试', 'Retry'), () => void this.read())); } }
    }
    private render(): void {
        if (!this.data || !this.list?.isConnected) return;
        const list = this.list, scroll = list.scrollTop;
        const expanded = new Set(Array.from(list.querySelectorAll<HTMLDetailsElement>('[data-history-detail]')).filter(element => element.open).map(element => element.dataset.historyDetail));
        list.replaceChildren();
        const hint = document.createElement('p'); hint.textContent = this.t('里程碑由发布流程生成，当前稿可继续修订。旧手工记录保留供查看；Git tag 可对比旧正文，发布情况另行核实。', 'Milestones come from publication while the manuscript evolves. Legacy manual records remain readable; Git tags allow comparison, with publication verified separately.'); list.append(hint);
        for (const item of this.data.items.slice(0, this.limit)) {
            const row = document.createElement('section'); row.className = 'reader-document-history-entry';
            const title = document.createElement('strong'); title.textContent = item.label;
            const note = document.createElement('p'); note.textContent = [this.kind(item), item.recordedAt.slice(0, 10), item.contentHash ? item.contentHash === this.data.sourceHash ? this.t('与当前稿一致', 'Matches current manuscript') : this.t('当前稿有更新', 'Current manuscript differs') : '', !item.available ? this.t('缺少旧正文快照', 'Previous source snapshot missing') : ''].filter(Boolean).join(' · ');
            const actions = document.createElement('div');
            const compare = this.button(this.t('对比正文', 'Compare manuscript'), () => void this.compare(item, compare)); compare.disabled ||= !item.available;
            actions.append(compare);
            if (!item.saved && item.kind === 'publication') {
                const restore = this.button(this.t('恢复发布记录', 'Recover publication record'), () => void this.remember(item)); restore.disabled ||= !item.available; actions.append(restore);
            }
            for (const artifact of item.artifacts || []) actions.append(this.button(artifact === 'publication.pdf' ? 'PDF' : artifact === 'lean.zip' ? this.t('Lean 文件包', 'Lean package') : this.t('源码包', 'Source package'), () => void this.download(item, artifact)));
            const details = document.createElement('details'), summary = document.createElement('summary'), fields = document.createElement('dl');
            details.dataset.historyDetail = item.id; details.open = expanded.has(item.id);
            summary.textContent = this.t('版本详情', 'Version details');
            const field = (name: string, value?: string) => { if (!value) return; const term = document.createElement('dt'), definition = document.createElement('dd'); term.textContent = name; definition.textContent = value; fields.append(term, definition); };
            field(this.t('完整版本名称', 'Full version name'), item.label);
            field(this.t('记录时间', 'Recorded at'), item.recordedAt);
            if (item.kind === 'publication' && item.contentHash) field(this.t('当前稿', 'Current manuscript'), item.contentHash === this.data.sourceHash ? this.t('与此发布版一致', 'Matches this published edition') : this.t('基于此发布版继续修订', 'Continues from this published edition'));
            field('Git tag', item.source?.tag); field(this.t('提交', 'Commit'), item.source?.commit);
            field(this.t('记录的源码 tag', 'Recorded source tag'), item.source?.sourceTag); field(this.t('源码提交', 'Source commit'), item.source?.sourceCommit);
            field(this.t('发布记录', 'Publication record'), item.source?.recordId); field('DOI', item.source?.doi);
            field(this.t('冻结版本', 'Frozen build'), item.source?.buildId);
            details.append(summary, fields); row.append(title, note, actions, details); list.append(row);
        }
        if (!this.data.items.length) { const empty = document.createElement('p'); empty.textContent = this.t('尚无里程碑或可恢复的版本。', 'No milestones or recoverable versions yet.'); list.append(empty); }
        if (this.data.items.length > this.limit) list.append(this.button(this.t('显示更早的历史', 'Show earlier history'), () => { this.limit += 20; this.render(); }));
        for (const warning of this.data.warnings) {
            const line = document.createElement('p'); line.className = 'reader-document-history-warning';
            line.textContent = this.host.context()?.language === 'zh' ? warning.startsWith('Showing') ? '仅显示最近的 100 个本地 tag。' : warning.startsWith('Tag discovery') ? '本次查找已达到时间上限，部分较早的 tag 尚未检查。' : '部分本地发布快照暂不可用。' : warning; list.append(line);
        }
        list.scrollTop = scroll;
    }
    private async compare(item: Item, trigger: HTMLElement): Promise<void> {
        this.preview.close(false); this.selected = item;
        const article = this.host.article(), blocks = Array.from(article.querySelectorAll<HTMLElement>('[data-source-start-line]'));
        const target = blocks.find(block => { const rect = block.getBoundingClientRect(); return rect.bottom > 90 && rect.top < window.innerHeight; }) || blocks[0] || article;
        await this.preview.open(target, trigger);
    }
    private async remember(item: Item): Promise<void> {
        const context = this.host.context(); if (!context || this.busy || item.kind !== 'publication') return;
        const identity = this.contextId(); this.busy = true; this.render();
        try {
            const response = await this.host.request('/api/document-history/import', { method: 'POST', headers: { ...this.headers(), 'content-type': 'application/json' }, body: JSON.stringify({ filePath: context.filePath, id: item.id, expectedContentHash: context.sourceHash }) });
            if (!response.ok) throw new Error(this.t('无法恢复该发布记录。请刷新后重试。', 'Cannot recover this publication record. Refresh and retry.'));
            if (identity === this.contextId()) { await this.host.saved(); this.host.report(this.t('发布记录和快照已恢复，当前正文保留。', 'Publication record and snapshot recovered; current manuscript preserved.')); }
        } catch (error) { if (identity === this.contextId()) this.host.report(error instanceof Error ? error.message : String(error)); }
        finally { this.busy = false; if (identity === this.contextId()) { this.data = undefined; if (this.details?.isConnected) await this.read(); } }
    }
    private async download(item: Item, artifact: string): Promise<void> {
        const identity = this.contextId();
        try {
            const response = await this.host.request('/api/publication/artifact?profile=' + encodeURIComponent(item.source!.profileId!) + '&build=' + encodeURIComponent(item.source!.buildId!) + '&file=' + encodeURIComponent(artifact), { headers: this.headers() });
            if (!response.ok) throw new Error(this.t('该版本的产物暂不可用。', 'This edition artifact is unavailable.'));
            const blob = await response.blob(); if (identity !== this.contextId()) return;
            const url = URL.createObjectURL(blob), anchor = document.createElement('a'); anchor.href = url; anchor.download = artifact; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1500);
        } catch (error) { if (identity === this.contextId()) this.host.report(error instanceof Error ? error.message : String(error)); }
    }
}
