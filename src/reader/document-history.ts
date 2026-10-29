import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

export interface DocumentMilestone {
    id: string;
    label: string;
    contentHash: string;
    recordedAt: string;
    kind: 'milestone' | 'publication' | 'git-tag';
    source?: { tag?: string; commit?: string; sourceTag?: string; sourceCommit?: string; profileId?: string; buildId?: string; recordId?: string; doi?: string };
}
export const documentHash = (value: string): string => createHash('sha256').update(value).digest('hex');
export const historyId = (value: unknown): string => documentHash(JSON.stringify(value)).slice(0, 32);
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const nodeFs = require('node:fs/promises');

/** History and snapshots stay inside the prepared project, without following state symlinks. */
export async function documentSafePath(root: string, relative: string): Promise<string> {
    if (!relative || path.isAbsolute(relative) || /[\\\x00-\x1f]/.test(relative) || relative.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid document history path.');
    let file = root;
    for (const part of relative.split('/')) {
        file = path.join(file, part);
        try { if ((await nodeFs.lstat(file)).isSymbolicLink()) throw new Error('Document history cannot follow symbolic links.'); }
        catch (error: any) { if (error.code !== 'ENOENT') throw error; }
    }
    return file;
}

export function normalizeMilestone(value: any): DocumentMilestone | undefined {
    if (!value || !/^[a-f0-9]{32}$/.test(value.id) || typeof value.label !== 'string' || !value.label.trim() || value.label.length > 80
        || !/^[a-f0-9]{64}$/i.test(value.contentHash) || typeof value.recordedAt !== 'string' || value.recordedAt.length > 80
        || !['milestone', 'publication', 'git-tag'].includes(value.kind)) return;
    const source = value.source && typeof value.source === 'object' ? Object.fromEntries(
        ['tag', 'commit', 'sourceTag', 'sourceCommit', 'profileId', 'buildId', 'recordId', 'doi'].filter(key => typeof value.source[key] === 'string' && value.source[key].length <= 256).map(key => [key, value.source[key]])) : undefined;
    return { id: value.id, label: value.label.trim(), contentHash: value.contentHash.toLowerCase(), recordedAt: value.recordedAt, kind: value.kind, ...(source ? { source } : {}) };
}

export async function saveDocumentSnapshot(root: string, content: string): Promise<string> {
    if (Buffer.byteLength(content) > MAX_SNAPSHOT_BYTES) throw new Error('This document exceeds the 8 MiB milestone snapshot limit.');
    const hash = documentHash(content), relative = `.math-workspace/document-snapshots/${hash}.md`;
    const file = await documentSafePath(root, relative); await fs.mkdir(path.dirname(file), { recursive: true });
    await documentSafePath(root, relative);
    const temporary = await documentSafePath(root, relative + '.tmp-' + randomBytes(12).toString('hex'));
    try {
        await fs.writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        try { await nodeFs.link(temporary, file); }
        catch (error: any) { if (error.code !== 'EEXIST') throw error; }
    } finally { await fs.rm(temporary, { force: true }); }
    if (documentHash(await fs.readFile(file, 'utf8')) !== hash) throw new Error('The stored milestone snapshot changed.');
    return hash;
}

export async function readDocumentSnapshot(root: string, hash: string): Promise<string | undefined> {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid milestone snapshot identity.');
    const file = await documentSafePath(root, `.math-workspace/document-snapshots/${hash}.md`);
    try {
        const stat = await fs.stat(file); if (!stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) throw new Error('Invalid milestone snapshot.');
        const content = await fs.readFile(file, 'utf8'); if (documentHash(content) !== hash) throw new Error('The stored milestone snapshot changed.'); return content;
    } catch (error: any) { if (error.code === 'ENOENT') return; throw error; }
}

/** One durable commit point for stages, selected baseline and append-only history. */
export async function withDocumentStateLock<T>(root: string, action: () => Promise<T>): Promise<T> {
    const relative = '.math-workspace/document-state.lock', lock = await documentSafePath(root, relative);
    await fs.mkdir(path.dirname(lock), { recursive: true });
    try { await fs.mkdir(lock); }
    catch (error: any) {
        if (error.code !== 'EEXIST') throw error;
        const recovery = await documentSafePath(root, relative + '.recovery');
        try { await fs.mkdir(recovery); } catch { throw new Error('Document history lock recovery is active. Retry shortly.'); }
        let stale: string | undefined;
        try {
            const owner = JSON.parse(await fs.readFile(await documentSafePath(root, relative + '/owner.json'), 'utf8'));
            if (!Number.isInteger(owner?.pid) || owner.pid < 1) throw new Error('The document history lock requires inspection.');
            try { process.kill(owner.pid, 0); throw new Error('Another document-stage or milestone operation is active. Retry after it finishes.'); }
            catch (probe: any) { if (probe.code !== 'ESRCH') throw probe; }
            stale = lock + '.stale-' + randomBytes(8).toString('hex'); await nodeFs.rename(lock, stale); await fs.mkdir(lock);
        } finally { if (stale) await fs.rm(stale, { recursive: true, force: true }); await fs.rm(recovery, { recursive: true, force: true }); }
    }
    try { await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 }); return await action(); }
    finally { await fs.rm(lock, { recursive: true, force: true }); }
}

export async function writeDocumentRecords(root: string, relative: string, records: unknown): Promise<void> {
    const file = await documentSafePath(root, relative), temporaryRelative = relative + '.tmp-' + randomBytes(12).toString('hex');
    const temporary = await documentSafePath(root, temporaryRelative);
    const bytes = JSON.stringify({ schemaVersion: 2, documents: records }, null, 2) + '\n';
    if (Buffer.byteLength(bytes) > 16 * 1024 * 1024) throw new Error('The document history exceeds the 16 MiB metadata limit.');
    await fs.mkdir(path.dirname(file), { recursive: true });
    try { await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 }); await nodeFs.rename(temporary, file); }
    finally { await fs.rm(temporary, { force: true }); }
}
