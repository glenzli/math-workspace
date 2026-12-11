import * as path from 'node:path';
import {
    HASH_ID_RE, formatDisplayNumber, isMainlineKind, scanFormalDocuments, typeName,
    type DependencyGraph, type FormalReference, type LabelData
} from '@math-workspace/core';
import { isStrictDependencyEdge } from './dependency-markers';
import { isReaderGitBase, readReaderGitPrevious, readReaderGitReviewHistory } from './git-changes';
import type { ReaderGitChanges, ReaderGitHunk, ReaderRevisionObject, ReaderRevisionReview } from './git-change-types';
import type { WorkspaceSnapshot } from './workspace';

const fs = require('node:fs/promises');
const { createHash, randomBytes } = require('node:crypto');
const reviewObjectsBySnapshot = new WeakMap<WorkspaceSnapshot, Map<string, ReaderRevisionObject[]>>();

async function readBaseline(file: string): Promise<string | undefined> {
    try {
        const value = (await fs.readFile(file, 'utf8')).trim();
        return isReaderGitBase(value) ? value : undefined;
    } catch (error: any) {
        if (error?.code !== 'ENOENT') throw error;
    }
}

async function saveBaseline(file: string, base: string, initialize: boolean): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomBytes(12).toString('hex');
    try {
        await fs.writeFile(temporary, base + '\n', { flag: 'wx', mode: 0o600 });
        if (!initialize) {
            await fs.rename(temporary, file);
            return;
        }
        // Concurrent Readers may both open a project for the first time. Once chosen,
        // the comparison stays pinned until someone explicitly selects another revision.
        await fs.link(temporary, file).catch((error: any) => {
            if (error?.code !== 'EEXIST') throw error;
        });
    } finally {
        await fs.rm(temporary, { force: true });
    }
}

export async function openRevisionReview(root: string, directory: string, selected?: string): Promise<ReaderRevisionReview | undefined> {
    const key = createHash('sha256').update(await fs.realpath(root)).digest('hex');
    const file = path.join(directory, key + '.base');
    const stored = await readBaseline(file);
    const history = await readReaderGitReviewHistory(root, stored);
    if (history.status !== 'ready' || !history.base) return history;
    if (selected !== undefined) {
        const base = history.revisions.find(item => item.id === selected) || (history.base.id === selected ? history.base : undefined);
        if (!base) return undefined;
        if (stored !== base.id) await saveBaseline(file, base.id, false);
        return { ...history, base };
    }
    if (stored !== undefined) return history;
    await saveBaseline(file, history.base.id, true);
    const initialized = await readBaseline(file);
    return initialized && initialized !== history.base.id ? readReaderGitReviewHistory(root, initialized) : history;
}

function stillVisibleLine(oldLine: number, hunks: ReaderGitHunk[], lineCount: number): number {
    let line = oldLine;
    for (const hunk of hunks) {
        if (hunk.beforeStartLine > oldLine) break;
        if (oldLine < hunk.beforeStartLine + hunk.beforeCount) {
            line = hunk.startLine + (hunk.count ? 0 : 1);
            break;
        }
        line += hunk.count - hunk.beforeCount;
    }
    return Math.max(1, Math.min(line, lineCount));
}

/** Compare source blocks by stable ID. Line movement by itself has no effect on the comparison. */
function projectRevisionObjects(
    snapshot: WorkspaceSnapshot, filePath: string, content: string, previous: string | undefined, hunks: ReaderGitHunk[]
): ReaderRevisionObject[] {
    const config = snapshot.state.config;
    const current = snapshot.state.labels as Record<string, LabelData>;
    const older = previous === undefined ? {} : scanFormalDocuments([{ filePath, content: previous }], config).labels;
    const localIds = Object.entries(current).filter(([, label]) => label.filePath === filePath).map(([id]) => id);
    const objects = new Map<string, ReaderRevisionObject>();
    const fallbackReferences = new Set<string>();
    const lineCount = content.split(/\r?\n/).length;
    for (const id of new Set([...localIds, ...Object.keys(older)])) {
        if (!HASH_ID_RE.test(id)) continue;
        const after = current[id]?.filePath === filePath ? current[id] : undefined;
        const before = older[id];
        const label = after || before;
        if (!label || !(isMainlineKind(label.type) || label.type === 'def' || label.type === 'remark')) continue;
        const changes: ReaderRevisionObject['changes'] = [];
        if (!before) changes.push('added');
        else if (!after) changes.push('removed');
        else {
            if (after.type !== before.type || after.title !== before.title || after.content !== before.content) changes.push('statement');
            if (after.proofContent !== before.proofContent) changes.push('proof');
        }
        if (!changes.length) continue;
        if (!after || label.type === 'def') fallbackReferences.add(id);
        const line = (label.startLine ?? 0) + 1;
        objects.set(id, {
            id, title: label.title, changes, downstream: [],
            display: [typeName(config, label.type), after && formatDisplayNumber(after)].filter(Boolean).join(' '),
            line: after ? line : stillVisibleLine(line, hunks, lineCount)
        });
    }
    if (!objects.size) return [];
    const graph: DependencyGraph | undefined = snapshot.state.dependencyGraph;
    const nodes = new Map(graph?.nodes.map(node => [node.id, node]));
    for (const edge of graph?.edges || []) {
        const target = objects.get(edge.to);
        if (!target || fallbackReferences.has(edge.to) || !isStrictDependencyEdge(edge) || edge.where === 'body') continue;
        const source = nodes.get(edge.from);
        target.downstream.push({ filePath: edge.path, line: edge.line, title: source?.title || source?.display || edge.path, where: edge.where });
    }
    for (const ref of (snapshot.state.references || []) as FormalReference[]) {
        if (!fallbackReferences.has(ref.id)) continue;
        objects.get(ref.id)!.downstream.push({ filePath: ref.file, line: ref.line, title: path.basename(ref.file), where: 'reference' });
    }
    return [...objects.values()].sort((a, b) => a.line - b.line);
}

export async function readRevisionReviewObjects(
    root: string, snapshot: WorkspaceSnapshot, content: string, base: string, changes: ReaderGitChanges
): Promise<ReaderGitChanges> {
    if (changes.status !== 'ready' || !changes.ranges.length && !changes.deletions.length
        || !snapshot.state.pages.some((page: { filePath: string; documentMode?: string }) => page.filePath === changes.filePath && page.documentMode !== 'draft')) return changes;
    let cache = reviewObjectsBySnapshot.get(snapshot);
    if (!cache) { cache = new Map(); reviewObjectsBySnapshot.set(snapshot, cache); }
    const key = base + '\0' + changes.filePath;
    let objects = cache.get(key);
    if (!objects) {
        const previous = await readReaderGitPrevious(root, changes.filePath, content, base);
        if (previous.status !== 'ready') return { ...changes, status: previous.status, ranges: [], deletions: [], hunks: [] };
        objects = projectRevisionObjects(snapshot, changes.filePath, content, previous.content, changes.hunks || []);
        cache.set(key, objects);
        if (cache.size > 32) cache.delete(cache.keys().next().value!);
    }
    return { ...changes, reviewObjects: objects };
}
