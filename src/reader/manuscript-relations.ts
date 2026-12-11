import * as path from 'node:path';
import {
    HASH_ID_RE, formatDisplayNumber, isMainlineKind, typeName,
    type FormalReference, type LabelData, type PageData
} from '@math-workspace/core';
import { documentHash, documentSafePath } from './document-history';
import { readReaderGitPrevious } from './git-changes';
import type {
    ManuscriptExampleRelation, ManuscriptObject, ManuscriptRelations, ManuscriptSourceRecord, ManuscriptSourceSelection
} from './manuscript-relation-types';
import type { WorkspaceSnapshot } from './workspace';

const fs = require('node:fs/promises');
const { randomBytes } = require('node:crypto');
const DIRECTORY = '.math-workspace/manuscript-sources';
const MAX_EXCERPT_BYTES = 48 * 1024;
const MAX_RECORD_BYTES = 320 * 1024;
const ID = /^[a-f0-9]{32}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const isExample = (kind: string) => kind === 'example' || kind === 'counterexample';
const isTarget = (kind: string) => isMainlineKind(kind) || isExample(kind) || ['def', 'remark', 'exercise', 'solution'].includes(kind);

export class ManuscriptRelationError extends Error {
    constructor(readonly status: number, message: string) { super(message); }
}

function selection(value: unknown): ManuscriptSourceSelection {
    const input = value as ManuscriptSourceSelection | undefined;
    if (!input || typeof input.filePath !== 'string' || !input.filePath || input.filePath.length > 2048
        || !Number.isSafeInteger(input.startLine) || !Number.isSafeInteger(input.endLine) || input.startLine < 1 || input.endLine < input.startLine
        || typeof input.sourceHash !== 'string' || !SHA256.test(input.sourceHash)) {
        throw new ManuscriptRelationError(400, 'Select a source range in an open draft.');
    }
    return { filePath: input.filePath, startLine: input.startLine, endLine: input.endLine, sourceHash: input.sourceHash };
}

function sourceId(targetId: string, source: ManuscriptSourceSelection, excerpt: string): string {
    return documentHash(JSON.stringify([targetId, source.filePath, source.sourceHash, source.startLine, source.endLine, excerpt])).slice(0, 32);
}

function linesOf(content: string): string[] { return content.split(/\r?\n/); }

function excerptAt(lines: string[], source: ManuscriptSourceSelection): string | undefined {
    if (source.endLine > lines.length) return;
    return lines.slice(source.startLine - 1, source.endLine).join('\n');
}

function recordPath(id: string): string { return DIRECTORY + '/' + id + '.json'; }

async function readRecord(root: string, id: string): Promise<ManuscriptSourceRecord | undefined> {
    const file = await documentSafePath(root, recordPath(id));
    let data: any;
    try {
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > MAX_RECORD_BYTES) throw new Error('Invalid manuscript source record size.');
        data = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error: any) {
        if (error.code === 'ENOENT') return;
        throw error;
    }
    const source = selection(data?.source);
    if (data?.schemaVersion !== 1 || data.id !== id || typeof data.targetId !== 'string' || !HASH_ID_RE.test(data.targetId)
        || typeof data.recordedAt !== 'string' || typeof data.source.excerpt !== 'string'
        || Buffer.byteLength(data.source.excerpt) > MAX_EXCERPT_BYTES || sourceId(data.targetId, source, data.source.excerpt) !== id
        || data.source.commit !== undefined && (typeof data.source.commit !== 'string' || !COMMIT.test(data.source.commit))) {
        throw new Error('Invalid manuscript source record.');
    }
    return { id, targetId: data.targetId, recordedAt: data.recordedAt, source: { ...source, excerpt: data.source.excerpt, commit: data.source.commit } };
}

async function records(root: string): Promise<ManuscriptSourceRecord[]> {
    let names: string[];
    try { names = await fs.readdir(await documentSafePath(root, DIRECTORY)); }
    catch (error: any) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
    const result: ManuscriptSourceRecord[] = [];
    for (const name of names.sort()) {
        const id = name.slice(0, -5);
        if (!name.endsWith('.json') || !ID.test(id)) continue;
        const record = await readRecord(root, id);
        if (record) result.push(record);
    }
    return result.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt) || a.id.localeCompare(b.id));
}

async function saveRecord(root: string, record: ManuscriptSourceRecord): Promise<ManuscriptSourceRecord> {
    const file = await documentSafePath(root, recordPath(record.id));
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = await documentSafePath(root, recordPath(record.id) + '.tmp-' + randomBytes(8).toString('hex'));
    try {
        await fs.writeFile(temporary, JSON.stringify({ schemaVersion: 1, ...record }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        try { await fs.link(temporary, file); }
        catch (error: any) { if (error.code !== 'EEXIST') throw error; }
    } finally { await fs.rm(temporary, { force: true }); }
    const saved = await readRecord(root, record.id);
    if (!saved || saved.source.excerpt !== record.source.excerpt) throw new Error('The saved manuscript source could not be verified.');
    return saved;
}

export async function addManuscriptSource(root: string, snapshot: WorkspaceSnapshot, input: any): Promise<ManuscriptSourceRecord> {
    const source = selection(input?.source), targetId = input?.targetId;
    if (typeof targetId !== 'string' || !HASH_ID_RE.test(targetId)) throw new ManuscriptRelationError(400, 'Choose a formal object.');
    const pages = snapshot.state.pages as PageData[];
    const draft = pages.find(page => page.filePath === source.filePath);
    const target = snapshot.state.labels?.[targetId] as LabelData | undefined;
    if (draft?.documentMode !== 'draft' || !target || !isTarget(target.type)) {
        throw new ManuscriptRelationError(409, 'The draft or formal target is no longer available.');
    }
    const sourceText = snapshot.documents.get(source.filePath), targetText = snapshot.documents.get(target.filePath);
    if (sourceText === undefined || targetText === undefined || documentHash(sourceText) !== source.sourceHash) {
        throw new ManuscriptRelationError(409, 'The selected draft has changed. Select the source again.');
    }
    const excerpt = excerptAt(linesOf(sourceText), source);
    if (!excerpt?.trim() || Buffer.byteLength(excerpt) > MAX_EXCERPT_BYTES) {
        throw new ManuscriptRelationError(400, 'Select a nonempty source passage of at most 48 KiB.');
    }
    const previous = await readReaderGitPrevious(root, source.filePath, sourceText);
    const commit = previous.content !== undefined && excerptAt(linesOf(previous.content), source) === excerpt ? previous.commit : undefined;
    const [onDiskSource, onDiskTarget] = await Promise.all([source.filePath, target.filePath].map(async file => fs.readFile(await documentSafePath(root, file), 'utf8')));
    if (onDiskSource !== sourceText || onDiskTarget !== targetText) {
        throw new ManuscriptRelationError(409, 'The draft or formal target has changed. Refresh the Reader.');
    }
    return saveRecord(root, {
        id: sourceId(targetId, source, excerpt), targetId, recordedAt: new Date().toISOString(),
        source: { ...source, excerpt, ...(commit ? { commit } : {}) }
    });
}

function presentObject(snapshot: WorkspaceSnapshot, id: string, label: LabelData): ManuscriptObject {
    return {
        id, kind: label.type, title: label.title || id, filePath: label.filePath, line: (label.startLine ?? 0) + 1,
        display: [typeName(snapshot.state.config, label.type), formatDisplayNumber(label)].filter(Boolean).join(' ')
    };
}

function exampleRelations(snapshot: WorkspaceSnapshot, filePath: string, labels: Record<string, LabelData>): ManuscriptExampleRelation[] {
    const byFile = new Map<string, Array<{ id: string; label: LabelData }>>();
    for (const [id, label] of Object.entries(labels)) {
        if (!HASH_ID_RE.test(id) || !isExample(label.type) || label.startLine === undefined) continue;
        const list = byFile.get(label.filePath) || [];
        list.push({ id, label });
        byFile.set(label.filePath, list);
    }
    const result = new Map<string, ManuscriptExampleRelation>();
    for (const ref of snapshot.state.references as FormalReference[]) {
        const target = labels[ref.id];
        if (!target || !HASH_ID_RE.test(ref.id) || !isTarget(target.type) || target.filePath !== filePath && ref.file !== filePath) continue;
        const owner = byFile.get(ref.file)?.find(({ label }) => ref.line >= label.startLine! + 1 && ref.line <= (label.endLine ?? label.startLine!) + 1);
        if (!owner || owner.id === ref.id) continue;
        const key = owner.id + ':' + ref.id;
        if (result.has(key)) continue;
        const context = linesOf(snapshot.documents.get(ref.file) || '')[ref.line - 1] || '';
        const index = Math.max(0, context.indexOf('@' + ref.id) - 55);
        result.set(key, {
            example: presentObject(snapshot, owner.id, owner.label), target: presentObject(snapshot, ref.id, target),
            referenceLine: ref.line, context: (index ? '…' : '') + context.slice(index, index + 220) + (context.length > index + 220 ? '…' : '')
        });
    }
    return [...result.values()];
}

export async function readManuscriptRelations(root: string, snapshot: WorkspaceSnapshot, filePath: string): Promise<ManuscriptRelations> {
    if (!snapshot.documents.has(filePath)) throw new ManuscriptRelationError(404, 'Open a manuscript in the bound project.');
    const pages = new Map<string, PageData>((snapshot.state.pages as PageData[]).map(page => [page.filePath, page]));
    const labels = snapshot.state.labels as Record<string, LabelData>;
    const targets = Object.entries(labels).filter(([id, label]) => HASH_ID_RE.test(id) && label.filePath === filePath && isTarget(label.type))
        .map(([id, label]) => presentObject(snapshot, id, label)).sort((a, b) => a.line - b.line);
    const sources = (await records(root)).filter(record => labels[record.targetId]?.filePath === filePath || record.source.filePath === filePath)
        .map(record => {
            const source = record.source, sourceText = snapshot.documents.get(source.filePath);
            const sourceTitle = pages.get(source.filePath)?.title || path.basename(source.filePath);
            const currentSource = sourceText !== undefined && excerptAt(linesOf(sourceText), source) === source.excerpt
                ? { filePath: source.filePath, line: source.startLine, title: sourceTitle } : undefined;
            const label = labels[record.targetId];
            return { ...record, sourceTitle, currentSource, target: label && presentObject(snapshot, record.targetId, label) };
        });
    return { filePath, targets, sources, examples: exampleRelations(snapshot, filePath, labels) };
}
