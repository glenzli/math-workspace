import type { ReaderGitRevision, ReaderRevisionObject, ReaderRevisionReview } from '../git-change-types';
import type { ReaderPage } from './formal-renderer';
import type { ReaderRevisionHighlights } from './reader-uncommitted';

interface ReviewContext { project: string; token: string; filePath?: string; language: 'zh' | 'en' }
interface ReaderRevisionReviewHost {
    context(): ReviewContext | undefined;
    request(route: string, options?: RequestInit): Promise<Response>;
    highlights(): ReaderRevisionHighlights;
    setBaseline(base?: string): void;
    pages(): ReaderPage[];
    locate(filePath: string, line?: number): void;
    leanBuild(id: string): string | undefined;
    openLean(id: string): void;
    canCompare(): boolean;
    compare(trigger: HTMLButtonElement): void;
    close(): void;
    reposition(): void;
}

const changeLabels = {
    zh: { added: '新增', removed: '移出或删除', statement: '陈述改动', proof: '证明改动' },
    en: { added: 'Added', removed: 'Moved out or removed', statement: 'Statement changed', proof: 'Proof changed' }
};

function button(text: string, action: (trigger: HTMLButtonElement) => void, className: string): HTMLButtonElement {
    const item = document.createElement('button');
    item.type = 'button'; item.className = className; item.textContent = text;
    item.addEventListener('click', () => action(item));
    return item;
}

/** The baseline selector and the current manuscript's review list use the same comparison as the highlights. */
export class ReaderRevisionReviewPanel {
    private container?: HTMLElement;
    private project = '';
    private request?: AbortController;
    private session?: ReaderRevisionReview;
    private error = false;
    private rendered = '';
    private attemptedHead?: string;
    private workbench = false;

    constructor(private readonly host: ReaderRevisionReviewHost) {}

    mount(container: HTMLElement, workbench = false): void {
        this.reset();
        this.container = container; this.workbench = workbench;
        this.project = this.projectIdentity();
        void this.load();
    }

    reset(): void {
        this.request?.abort();
        this.request = undefined; this.container = undefined; this.session = undefined;
        this.rendered = ''; this.error = false; this.attemptedHead = undefined;
    }

    update(): void {
        if (!this.container?.isConnected) return;
        if (this.project !== this.projectIdentity()) { this.reset(); return; }
        const files = this.host.highlights().files;
        if (files?.head && this.session?.status === 'ready' && files.head !== this.session.head
            && files.head !== this.attemptedHead && !this.request) {
            this.attemptedHead = files.head;
            void this.load();
            return;
        }
        this.render();
    }

    private projectIdentity(): string {
        const context = this.host.context();
        return JSON.stringify([context?.project, context?.token]);
    }

    private async load(base?: string): Promise<void> {
        const context = this.host.context();
        if (!context || !this.container || this.request) return;
        const request = this.request = new AbortController();
        const current = () => this.request === request && !request.signal.aborted && this.project === this.projectIdentity();
        this.error = false; this.render();
        try {
            const response = await this.host.request('/api/revision-review', {
                method: 'POST', signal: request.signal,
                headers: { 'content-type': 'application/json', 'x-math-workspace-token': context.token, 'x-math-workspace-project': context.project },
                body: JSON.stringify(base === undefined ? {} : { base })
            });
            if (!current()) return;
            if (!response.ok) { this.error = true; return; }
            const session = await response.json() as ReaderRevisionReview;
            if (!current()) return;
            const preserveHighlight = this.session === undefined || this.host.highlights().base !== undefined;
            this.session = session;
            if (preserveHighlight && session.status === 'ready' && session.base) this.host.setBaseline(session.base.id);
        } catch { if (current()) this.error = true; }
        finally {
            if (current()) { this.request = undefined; this.render(); }
        }
    }

    private t(zh: string, en: string): string { return this.host.context()?.language === 'zh' ? zh : en; }

    private revisionLabel(revision: ReaderGitRevision): string {
        if (revision.id === 'empty') return this.t('从空稿开始', 'Start from an empty manuscript');
        const current = revision.id === this.session?.head ? this.t('当前提交', 'Current commit') : '';
        const date = revision.date ? new Date(revision.date).toLocaleDateString(this.t('zh-CN', 'en'), { month: 'short', day: 'numeric' }) : '';
        return [current, date, revision.subject, revision.id.slice(0, 8)].filter(Boolean).join(' · ');
    }

    private render(): void {
        const container = this.container, context = this.host.context();
        if (!container || !context) return;
        const highlights = this.host.highlights(), session = this.session;
        const page = highlights.page?.filePath === context.filePath ? highlights.page : undefined;
        const objects = page?.reviewObjects || [];
        const pages = this.host.pages().filter(item => highlights.files?.files[item.filePath]);
        const canCompare = this.host.canCompare();
        const signature = JSON.stringify([context, session, this.error, !!this.request, highlights.error, highlights.base, canCompare,
            highlights.files?.status, page, pages.map(item => [item.filePath, item.title]), objects.map(item => this.host.leanBuild(item.id))]);
        if (signature === this.rendered) return;
        this.rendered = signature;
        const focused = container.contains(document.activeElement) ? (document.activeElement as HTMLElement | null)?.id : undefined;
        const expanded = new Set([...container.querySelectorAll<HTMLDetailsElement>('details')].filter(item => item.open).map(item => item.id));
        container.replaceChildren();

        if (this.workbench) {
            const heading = document.createElement('h2'); heading.className = 'desktop-revision-heading'; heading.textContent = this.t('稿件修订', 'Manuscript revisions'); container.append(heading);
        }

        if (!session?.base || this.error) {
            const message = document.createElement('p'); message.className = 'reader-revision-status'; message.setAttribute('role', 'status');
            message.textContent = this.error ? this.t('无法读取或保存审阅基准。', 'Could not load or save the review baseline.')
                : session?.status === 'not-git' ? this.t('近期修订需要 Git 历史。', 'Revision review requires a Git repository.')
                : session?.status === 'unavailable' ? this.t('暂时无法读取 Git 历史。', 'Git history is currently unavailable.')
                : this.t('正在读取审阅基准…', 'Loading the review baseline…');
            container.append(message);
            if (this.error || session?.status === 'unavailable') container.append(button(this.t('重试', 'Retry'), () => void this.load(), 'reader-revision-action'));
            if (!session?.base) { this.host.reposition(); return; }
        }

        const baseline = document.createElement('label'), revisions = document.createElement('select');
        baseline.className = 'reader-revision-control'; baseline.textContent = this.t('审阅基准', 'Review baseline');
        revisions.id = 'reader-revision-baseline';
        revisions.title = this.t('基准保存在本机。选择当前提交可开始新一轮。', 'The baseline is saved locally. Choose the current commit to start a new round.');
        const choices = session.revisions.some(entry => entry.id === session.base?.id) ? session.revisions : [session.base, ...session.revisions];
        for (const revision of choices) {
            const option = document.createElement('option');
            option.value = revision.id; option.textContent = this.revisionLabel(revision); revisions.append(option);
        }
        revisions.value = session.base.id; revisions.disabled = !!this.request;
        revisions.addEventListener('change', () => void this.load(revisions.value));
        baseline.append(revisions); container.append(baseline);
        container.append(button(this.t('关闭高亮', 'Stop highlighting'), () => {
            this.host.close(); this.host.setBaseline(undefined);
        }, 'reader-revision-action reader-revision-stop'));

        const status = document.createElement('p'); status.className = 'reader-revision-status'; status.setAttribute('role', 'status');
        if (highlights.error || highlights.files?.status === 'unavailable' || page?.status === 'unavailable') {
            status.textContent = this.t('无法完成对照。可以重选审阅基准。', 'Could not compare revisions. Try selecting another baseline.');
        } else if (!highlights.files) {
            status.textContent = this.t('正在查找近期改动…', 'Finding recent revisions…');
        } else if (!pages.length) {
            status.textContent = this.t('自审阅基准以来没有稿件改动。', 'No manuscript changes since the review baseline.');
        }
        if (status.textContent) container.append(status);
        if (pages.length && this.workbench) {
            const heading = document.createElement('h3'); heading.className = 'desktop-revision-list-heading'; heading.textContent = this.t(`改动稿件 · ${pages.length}`, `Changed manuscripts · ${pages.length}`);
            const list = document.createElement('nav'); list.className = 'desktop-revision-pages'; list.setAttribute('aria-label', heading.textContent);
            for (const item of pages) {
                const entry = button(item.title || item.filePath, () => this.host.locate(item.filePath), 'desktop-revision-page');
                entry.title = item.filePath; entry.setAttribute('aria-current', String(item.filePath === context.filePath));
                const marker = document.createElement('span'); marker.className = highlights.files?.files[item.filePath] === 'added' ? 'is-added' : 'is-modified';
                marker.textContent = highlights.files?.files[item.filePath] === 'added' ? '+' : '·'; entry.prepend(marker);
                list.append(entry);
            }
            container.append(heading, list);
        } else if (pages.length) {
            const label = document.createElement('label'), picker = document.createElement('select');
            label.className = 'reader-revision-control';
            label.textContent = this.t(`改动稿件 · ${pages.length} 篇`, `Changed manuscripts · ${pages.length}`);
            picker.id = 'reader-revision-manuscript';
            const placeholder = document.createElement('option');
            placeholder.value = ''; placeholder.textContent = this.t('选择稿件', 'Choose a manuscript'); placeholder.disabled = true;
            picker.append(placeholder);
            for (const item of pages) {
                const option = document.createElement('option'); option.value = item.filePath;
                option.textContent = [item.volumeTitle, item.title || item.filePath].filter(Boolean).join(' · ');
                picker.append(option);
            }
            picker.value = pages.some(item => item.filePath === context.filePath) ? context.filePath! : '';
            picker.addEventListener('change', () => this.host.locate(picker.value));
            label.append(picker); container.append(label);
        }

        if (page?.status === 'ready' && context.filePath) {
            const first = Math.min(page.ranges[0]?.startLine ?? Infinity, (page.deletions[0]?.afterLine ?? Infinity) + 1);
            if (Number.isFinite(first)) {
                const path = context.filePath;
                const actions = document.createElement('div'); actions.className = 'reader-revision-actions';
                actions.append(button(this.t('查看第一处改动', 'Go to the first change'), () => this.host.locate(path, first), 'reader-revision-action'));
                if (canCompare) actions.append(button(this.workbench ? this.t('展开增删对照', 'Compare changes') : this.t('对照旧稿', 'Compare previous draft'), trigger => this.host.compare(trigger), 'reader-revision-action'));
                container.append(actions);
                if (objects.length) this.renderObjects(container, path, objects, expanded, context.language);
            }
        }
        this.host.reposition();
        if (focused) container.querySelector<HTMLElement>('#' + focused)?.focus({ preventScroll: true });
    }

    private renderObjects(container: HTMLElement, filePath: string, objects: ReaderRevisionObject[], expanded: Set<string>, language: 'zh' | 'en'): void {
        const list = document.createElement('ul'); list.className = 'reader-revision-objects';
        for (const object of objects) {
            const item = document.createElement('li'), row = document.createElement('div');
            row.className = 'reader-revision-object';
            const title = [object.display, object.title].filter(Boolean).join(' · ');
            row.append(button(title, () => this.host.locate(filePath, object.line), 'reader-revision-link'));
            const reason = document.createElement('span'); reason.className = 'reader-revision-status';
            reason.textContent = object.changes.map(change => changeLabels[language][change]).join(' · '); row.append(reason);
            const lean = this.host.leanBuild(object.id);
            if (lean) row.append(button(lean, () => this.host.openLean(object.id), 'reader-revision-action'));
            item.append(row);
            if (object.downstream.length) {
                const details = document.createElement('details'), summary = document.createElement('summary');
                details.id = 'review-refs-' + object.id; details.open = expanded.has(details.id);
                summary.textContent = this.t(`直接引用 · ${object.downstream.length} 处`, `Direct references · ${object.downstream.length}`);
                details.append(summary);
                for (const ref of object.downstream) {
                    const where = ref.where === 'statement' ? this.t('陈述', 'statement') : ref.where === 'proof' ? this.t('证明', 'proof') : this.t('引用', 'reference');
                    details.append(button(`${ref.title} · ${where} · ${this.t(`第 ${ref.line} 行`, `line ${ref.line}`)}`,
                        () => this.host.locate(ref.filePath, ref.line), 'reader-revision-link'));
                }
                item.append(details);
            }
            list.append(item);
        }
        container.append(list);
    }
}
