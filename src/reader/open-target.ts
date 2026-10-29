import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { findMathWorkspaceRoot } from '../project-root';
import type { ReaderMode } from './mode';

export interface ReaderOpenTarget {
    rootPath: string;
    mode: ReaderMode;
    pagePath?: string;
    configurationError?: string;
}

/** Resolving an explicitly chosen file/folder never initializes a project. */
export async function resolveReaderTarget(input: string, readingOnly = false): Promise<ReaderOpenTarget> {
    const selected = await fs.realpath(path.resolve(input)), stat = await fs.stat(selected);
    if (!stat.isDirectory() && (!stat.isFile() || path.extname(selected).toLowerCase() !== '.md')) throw new Error('Choose a Markdown file or a local folder.');
    const configured = await findMathWorkspaceRoot(selected);
    const rootPath = configured || (stat.isDirectory() ? selected : path.dirname(selected));
    const target: ReaderOpenTarget = { rootPath, mode: configured && !readingOnly ? 'workspace' : 'reading',
        ...(!stat.isDirectory() ? { pagePath: path.relative(rootPath, selected).split(path.sep).join('/') } : {}) };
    if (configured && !readingOnly) {
        try {
            const config = JSON.parse(await fs.readFile(path.join(configured, '.math-workspace/config.json'), 'utf8'));
            if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Configuration must be a JSON object.');
        } catch (error) { target.configurationError = error instanceof Error ? error.message : String(error); }
    }
    return target;
}
