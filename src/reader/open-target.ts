import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { findMathWorkspaceRoot } from '../project-root';
import type { ReaderMode } from './mode';
import { isWorkspacePagePath } from './workspace';
import { isReadingMarkdownPath } from './reading-formats';

const nodeFs = require('node:fs');

export interface ReaderOpenTarget {
    rootPath: string;
    mode: ReaderMode;
    pagePath?: string;
    configurationError?: string;
}

/** Git directories and linked-worktree files identify a project without starting Git. */
async function findReadingRepositoryRoot(directory: string): Promise<string | undefined> {
    let current = directory;
    while (true) {
        try {
            const marker = path.join(current, '.git'), stat = await nodeFs.promises.lstat(marker);
            if (stat.isDirectory() || stat.isFile() && stat.size <= 8192
                && /^gitdir: [^\r\n]+\r?\n?$/.test(await fs.readFile(marker, 'utf8'))) return current;
        } catch { /* A missing or unreadable marker does not identify a repository. */ }
        const parent = path.dirname(current);
        if (parent === current) return undefined;
        current = parent;
    }
}

/** Resolving an explicitly chosen file/folder never initializes a project. */
export async function resolveReaderTarget(input: string, readingOnly = false, pagePath?: string): Promise<ReaderOpenTarget> {
    const selected = await fs.realpath(path.resolve(input)), stat = await fs.stat(selected);
    if (!stat.isDirectory() && (!stat.isFile() || !isReadingMarkdownPath(selected))) throw new Error('Choose a Markdown file or a local folder.');
    const configured = await findMathWorkspaceRoot(selected);
    const rootPath = configured || (stat.isDirectory() ? selected : await findReadingRepositoryRoot(path.dirname(selected)) || path.dirname(selected));
    if (pagePath) {
        const message = 'Choose a Markdown page inside the selected folder.';
        if (path.isAbsolute(pagePath) || pagePath.includes('\\') || !isReadingMarkdownPath(pagePath)) throw new Error(message);
        const page = await fs.realpath(path.resolve(rootPath, pagePath));
        const relative = path.relative(rootPath, page);
        if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)
            || !isReadingMarkdownPath(page) || !(await fs.stat(page)).isFile()) throw new Error(message);
        pagePath = relative.split(path.sep).join('/');
    } else if (!stat.isDirectory()) {
        pagePath = path.relative(rootPath, selected).split(path.sep).join('/');
    }
    const target: ReaderOpenTarget = { rootPath, mode: configured && !readingOnly ? 'workspace' : 'reading', ...(pagePath ? { pagePath } : {}) };
    if (configured && !readingOnly) {
        try {
            const config = JSON.parse(await fs.readFile(path.join(configured, '.math-workspace/config.json'), 'utf8'));
            if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Configuration must be a JSON object.');
            if (pagePath && (path.extname(pagePath).toLowerCase() !== '.md' || !isWorkspacePagePath(pagePath, config))) target.mode = 'reading';
        } catch (error) { target.configurationError = error instanceof Error ? error.message : String(error); }
    }
    return target;
}
