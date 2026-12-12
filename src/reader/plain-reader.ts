import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { WorkspaceSnapshot, WorkspaceChange } from './workspace';
import { readMarkdownFrontMatter } from './markdown-front-matter';
import { readingDirectoryFilter } from './reading-ignore';
import { isReadingMarkdownPath, readingMarkdownExtensions } from './reading-formats';
const nodeFs = require('node:fs');
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;

export class PlainReaderSource {
    private snapshot: WorkspaceSnapshot = { revision: 0, refreshedAt: '', documents: new Map(),
        state: { mode: 'reading', config: { language: 'zh' }, pages: [], labels: {}, definitions: [], symbols: [], issues: [], analysisPending: false } };
    private listeners = new Set<(change: WorkspaceChange) => void>();
    private watched = new Map<string, () => void>();
    private closed = false;
    constructor(readonly rootPath: string, private initialPagePath?: string) {}

    async start(): Promise<void> {
        if (this.initialPagePath) await this.loadPage(this.initialPagePath);
        else {
            for (const candidate of readingMarkdownExtensions.flatMap(extension => ['README', 'readme', 'index'].map(name => name + extension))) {
                try { await this.loadPage(candidate); break; }
                catch (error: any) { if (error.code !== 'ENOENT') throw error; }
            }
        }
        this.snapshot.state.initialPagePath = this.initialPagePath || this.snapshot.state.pages[0]?.filePath;
    }
    current(): WorkspaceSnapshot { return this.snapshot; }
    onChange(listener: (change: WorkspaceChange) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
    async close(): Promise<void> { this.closed = true; for (const [file, listener] of this.watched) nodeFs.unwatchFile(file, listener); this.watched.clear(); this.listeners.clear(); }
    async reload(): Promise<WorkspaceSnapshot> { for (const name of [...this.snapshot.documents.keys()]) await this.loadPage(name); return this.current(); }

    /** Only regular, in-root files are read. Directory and file symlinks are excluded. */
    async safePath(relative: string, directory = false): Promise<string> {
        if ((!relative && !directory) || path.isAbsolute(relative) || /[\\\x00-\x1f]/.test(relative)
            || relative.split('/').some(part => part === '..' || part === '.' || part.startsWith('.math-workspace') || part === '.git')) throw new Error('The reading path is outside the selected folder.');
        let result = this.rootPath;
        for (const part of relative.split('/').filter(Boolean)) {
            result = path.join(result, part);
            if ((await nodeFs.promises.lstat(result)).isSymbolicLink()) throw new Error('Reading mode cannot follow symbolic links.');
        }
        const stat = await fs.stat(result);
        if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error('The reading path is not a regular ' + (directory ? 'folder.' : 'file.'));
        return result;
    }
    async loadPage(filePath: string): Promise<WorkspaceSnapshot> {
        if (this.closed) throw new Error('The Reader is closed.');
        if (!isReadingMarkdownPath(filePath)) throw new Error('Reading mode opens Markdown files.');
        const absolute = await this.safePath(filePath);
        if ((await fs.stat(absolute)).size > MAX_DOCUMENT_BYTES) throw new Error('The Markdown file exceeds the 8 MiB reading limit.');
        const content = await fs.readFile(absolute, 'utf8');
        if (content.includes('\0') || Buffer.byteLength(content) > MAX_DOCUMENT_BYTES) throw new Error('The selected file is not a supported Markdown document.');
        if (this.snapshot.documents.get(filePath) === content) return this.current();
        const documents = new Map(this.snapshot.documents); documents.set(filePath, content);
        const frontMatter = readMarkdownFrontMatter(content);
        let title = frontMatter?.title;
        if (!title) {
            const lines = content.slice(frontMatter?.endOffset)
                .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, '')
                .replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/);
            const heading = lines.find((line, index) => /^ {0,3}#\s+/.test(line)
                || /^ {0,3}\S/.test(line) && /^ {0,3}=+\s*$/.test(lines[index + 1] || ''));
            title = heading?.replace(/^ {0,3}#\s+|\s+#+\s*$/g, '').trim() || path.posix.parse(filePath).name;
        }
        const page = { filePath, title, kind: 'reading', documentMode: 'reading', displayHeading: title, frontMatter };
        const pages = [...this.snapshot.state.pages.filter((item: any) => item.filePath !== filePath), page];
        this.snapshot = { revision: this.snapshot.revision + 1, refreshedAt: new Date().toISOString(), documents,
            state: { ...this.snapshot.state, pages } };
        if (!this.watched.has(absolute)) {
            const listener = () => { void this.loadPage(filePath).then(snapshot => { if (!this.closed) this.listeners.forEach(notify => notify({ snapshot, changedPaths: [filePath] })); }).catch(() => {}); };
            this.watched.set(absolute, listener); nodeFs.watchFile(absolute, { persistent: false, interval: 600 }, listener);
        }
        return this.current();
    }
    async directory(relative = ''): Promise<{ directory: string; entries: Array<{ path: string; name: string; directory: boolean }> }> {
        if (relative.split('/').some(part => part.startsWith('.') || ['node_modules', 'out', 'dist'].includes(part))) throw new Error('This folder is hidden in reading mode.');
        const folder = await this.safePath(relative, true), entries = await fs.readdir(folder, { withFileTypes: true });
        relative = path.relative(this.rootPath, folder).split(path.sep).join('/');
        const included = await readingDirectoryFilter(this.rootPath, relative);
        const visible = entries.filter(item => !item.name.startsWith('.') && item.name !== 'node_modules' && item.name !== 'out' && item.name !== 'dist'
            && (item.isDirectory() || item.isFile() && isReadingMarkdownPath(item.name)) && included(item.name, item.isDirectory()));
        if (visible.length > 500) throw new Error('This folder has more than 500 reading entries. Choose a smaller folder.');
        return { directory: relative, entries: visible.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name)).map(item => ({
            path: [relative, item.name].filter(Boolean).join('/'), name: item.name, directory: item.isDirectory() })) };
    }
}
