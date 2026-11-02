import type { ReaderSourceContext } from '../source-context-types';
import { readerAttribute, readerText } from './reader-ui-labels';

/** Owns source identity display and rejects results from a previous selected folder. */
export class ReaderSourceBadge {
    private generation = 0;
    private context: ReaderSourceContext | undefined;
    constructor(private readonly element: HTMLElement, private readonly language: () => 'zh' | 'en',
        private readonly request: (route: string) => Promise<Response>) {}

    bind(projectRoot?: string): void {
        const generation = ++this.generation;
        if (!projectRoot) { this.context = undefined; this.element.hidden = true; this.element.replaceChildren(); return; }
        if (this.context?.projectRoot !== projectRoot) this.context = { projectRoot, status: 'unavailable' };
        this.render();
        void this.request('/api/source-context').then(async response => {
            if (!response.ok) throw new Error('Source context is unavailable.');
            const context = await response.json() as ReaderSourceContext;
            if (generation !== this.generation || context.projectRoot !== projectRoot) return;
            this.context = context; this.render();
        }).catch(() => {
            if (generation !== this.generation) return;
            this.context = { projectRoot, status: 'unavailable' }; this.render();
        });
    }

    private summary(): string {
        const context = this.context!, en = this.language() === 'en';
        const name = context.repositoryName || context.projectRoot.split(/[\\/]/).filter(Boolean).at(-1) || context.projectRoot;
        if (context.status === 'not-git') return `${en ? 'Source' : '来源'}: ${name} · ${en ? 'Non-Git folder' : '非 Git 目录'}`;
        if (context.status !== 'ready') return `${en ? 'Source' : '来源'}: ${name} · ${en ? 'Git info unavailable' : 'Git 信息不可用'}`;
        const tree = context.worktree === 'linked' ? (en ? 'Linked worktree' : '关联工作树') : (en ? 'Main worktree' : '主工作树');
        const revision = context.branch || `${en ? 'Detached' : '分离提交'} ${(context.commit || '').slice(0, 8)}`;
        return `${en ? 'Source' : '来源'}: ${name} · ${tree} · ${revision}`;
    }

    private render(): void {
        const context = this.context;
        if (!context) return;
        const open = this.element.querySelector('details')?.open || false;
        const focused = this.element.contains(document.activeElement);
        this.element.hidden = false;
        const details = document.createElement('details'); details.open = open;
        const summary = document.createElement('summary');
        readerText(summary, () => this.summary()); readerAttribute(summary, 'title', () => this.summary());
        const content = document.createElement('dl');
        const row = (zh: string, en: string, value?: string) => {
            if (!value) return;
            const label = document.createElement('dt'), text = document.createElement('dd');
            readerText(label, () => this.language() === 'en' ? en : zh); text.textContent = value; content.append(label, text);
        };
        row('打开目录', 'Opened folder', context.projectRoot);
        row('仓库', 'Repository', context.repositoryRoot);
        row('工作树', 'Worktree', context.worktreeRoot);
        row('分支', 'Branch', context.branch);
        row('提交', 'Commit', context.commit);
        details.append(summary, content); this.element.replaceChildren(details);
        if (focused) summary.focus();
    }
}
