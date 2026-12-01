import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { pathPatternMatches, toPosix } from '@math-workspace/core';
import { documentHash, documentSafePath, historyId, normalizeMilestone, saveDocumentSnapshot, withDocumentStateLock, writeDocumentRecords, type DocumentMilestone } from './document-history';

export type DocumentMode = 'formal' | 'draft';
export type DocumentStage = 'draft' | 'revising' | 'stable';

interface CollectionRule {
    id: string;
    title: string;
    include: string[];
}

export interface DocumentCollection extends CollectionRule {
    mode: 'draft';
    groups: CollectionRule[];
}

export interface DocumentCheckpoint {
    id?: string;
    label: string;
    contentHash: string;
    recordedAt: string;
}

export interface DocumentStateRecord {
    stage?: DocumentStage;
    stableContentHash?: string;
    checkpoint?: DocumentCheckpoint;
    history?: DocumentMilestone[];
    updatedAt?: string;
}

export interface DocumentLifecycle {
    mode: DocumentMode;
    collectionId?: string;
    collectionTitle?: string;
    stage?: DocumentStage;
    changedSinceStable?: boolean;
    stableBaselineMissing?: boolean;
    checkpoint?: DocumentCheckpoint;
    milestoneCount?: number;
    publication?: DocumentMilestone;
    changedSincePublication?: boolean;
    changedSinceCheckpoint: boolean;
}

export interface DocumentStateSnapshot {
    schemaVersion: 2;
    stateFile: string;
    records: Record<string, DocumentStateRecord>;
    lifecycles: Record<string, DocumentLifecycle>;
    orphaned: string[];
}

export interface DocumentLifecycleUpdate {
    filePath: string;
    stage?: DocumentStage;
    /** Legacy requests are recognized only to return a clear publication-workflow error. */
    checkpointLabel?: string;
    checkpointId?: string;
    clearCheckpoint?: boolean;
    expectedContentHash?: string;
    milestone?: { entry: DocumentMilestone; content: string };
}

const STATE_FILE = '.math-workspace/documents.json';
const STAGES = new Set<DocumentStage>(['draft', 'revising', 'stable']);
const HARD_IGNORED_DIRECTORIES = new Set([
    '.git',
    '.lake',
    '.math-workspace',
    'node_modules',
    'out',
    'dist',
    '.vscode-test'
]);

function normalizedRelativePath(value: unknown): string {
    if (typeof value !== 'string') return '';
    const normalized = toPosix(value).replace(/^\/+/, '').replace(/\/+$/, '');
    if (!normalized || normalized.startsWith('../') || normalized.includes('/../') || path.posix.isAbsolute(normalized)) return '';
    return normalized;
}

function normalizedStage(value: unknown): DocumentStage | undefined {
    return typeof value === 'string' && STAGES.has(value as DocumentStage)
        ? value as DocumentStage
        : undefined;
}

function normalizedCheckpoint(value: unknown): DocumentCheckpoint | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    const label = typeof raw.label === 'string' ? raw.label.trim() : '';
    const contentHash = typeof raw.contentHash === 'string' ? raw.contentHash.trim() : '';
    const recordedAt = typeof raw.recordedAt === 'string' ? raw.recordedAt.trim() : '';
    if (!label || label.length > 80 || !/^[a-f0-9]{64}$/i.test(contentHash) || !recordedAt || recordedAt.length > 80) return undefined;
    return { label, contentHash: contentHash.toLowerCase(), recordedAt, ...(typeof raw.id === 'string' && /^[a-f0-9]{32}$/.test(raw.id) ? { id: raw.id } : {}) };
}

function normalizedRecord(value: unknown): DocumentStateRecord | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    const stage = normalizedStage(raw.stage);
    const stableContentHash = typeof raw.stableContentHash === 'string' && /^[a-f0-9]{64}$/i.test(raw.stableContentHash)
        ? raw.stableContentHash.toLowerCase() : undefined;
    const checkpoint = normalizedCheckpoint(raw.checkpoint);
    if (raw.history !== undefined && (!Array.isArray(raw.history) || raw.history.some(item => !normalizeMilestone(item)))) throw new Error('Document milestone history is invalid; existing history was preserved.');
    const history = Array.isArray(raw.history) ? raw.history.map(normalizeMilestone) as DocumentMilestone[] : [];
    if (new Set(history.map(item => item.id)).size !== history.length) throw new Error('Document milestone history contains duplicate identities.');
    const selected = checkpoint?.id ? history.find(item => item.id === checkpoint.id) : undefined;
    if (selected && (selected.label !== checkpoint.label || selected.contentHash !== checkpoint.contentHash || selected.recordedAt !== checkpoint.recordedAt)) throw new Error('The selected milestone conflicts with its immutable history.');
    if (checkpoint && !history.some(item => item.id === checkpoint.id || item.label === checkpoint.label && item.contentHash === checkpoint.contentHash && item.recordedAt === checkpoint.recordedAt)) {
        history.push({ ...checkpoint, id: checkpoint.id || historyId(checkpoint), kind: 'milestone' });
    }
    const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt.length <= 80 ? raw.updatedAt : undefined;
    if (!stage && !checkpoint && !history.length) return undefined;
    return {
        ...(stage ? { stage } : {}),
        ...(stage === 'stable' && stableContentHash ? { stableContentHash } : {}),
        ...(checkpoint ? { checkpoint } : {}),
        ...(history.length ? { history } : {}),
        ...(updatedAt ? { updatedAt } : {})
    };
}

function sourceHash(content: string): string {
    return createHash('sha256').update(content).digest('hex');
}

function normalizeCollectionRule(item: Record<string, unknown>, used: Set<string>): CollectionRule | undefined {
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const include = Array.isArray(item.include) ? item.include.map(normalizedRelativePath).filter(Boolean) : [];
    if (!id || id.length > 80 || used.has(id) || !include.length) return undefined;
    used.add(id);
    const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 120) : id;
    return { id, title, include: [...new Set(include)] };
}

export function documentCollections(config: any): DocumentCollection[] {
    const raw: unknown[] = Array.isArray(config?.documents?.collections) ? config.documents.collections : [];
    const used = new Set<string>();
    const collections: DocumentCollection[] = [];
    for (const candidate of raw) {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
        const item = candidate as Record<string, unknown>;
        if (item.mode !== 'draft') continue;
        const collection = normalizeCollectionRule(item, used);
        if (!collection) continue;
        const groups: CollectionRule[] = [];
        const groupIds = new Set<string>();
        for (const candidate of Array.isArray(item.groups) ? item.groups : []) {
            if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
            const group = normalizeCollectionRule(candidate, groupIds);
            if (group) groups.push(group);
        }
        collections.push({ ...collection, mode: 'draft', groups });
    }
    return collections;
}

export function findDocumentCollection(filePath: string, collections: readonly DocumentCollection[]): DocumentCollection | undefined {
    const normalized = normalizedRelativePath(filePath);
    if (!normalized) return undefined;
    return collections.find(collection => collection.include.some(pattern => pathPatternMatches(normalized, pattern)));
}

export function documentCollectionForPath(filePath: string, config: any): DocumentCollection | undefined {
    return findDocumentCollection(filePath, documentCollections(config));
}

export function documentModeForPath(filePath: string, config: any): DocumentMode {
    return documentCollectionForPath(filePath, config) ? 'draft' : 'formal';
}

export function collectionMayContainPath(directoryPath: string, collection: DocumentCollection): boolean {
    const directory = normalizedRelativePath(directoryPath);
    if (!directory) return true;
    return collection.include.some(pattern => {
        const prefix = normalizedRelativePath(pattern.split(/[?*]/, 1)[0]);
        if (!prefix) return true;
        return prefix === directory || prefix.startsWith(`${directory}/`) || directory.startsWith(`${prefix}/`);
    });
}

export function isHardIgnoredDirectory(name: string): boolean {
    return HARD_IGNORED_DIRECTORIES.has(name);
}

export function documentStateRelativePath(config: any): string {
    const configured = normalizedRelativePath(config?.documents?.stateFile);
    return configured || STATE_FILE;
}

function emptyState(stateFile: string): DocumentStateSnapshot {
    return { schemaVersion: 2, stateFile, records: {}, lifecycles: {}, orphaned: [] };
}

async function readRecords(rootPath: string, config: any): Promise<{ stateFile: string; records: Record<string, DocumentStateRecord> }> {
    const stateFile = documentStateRelativePath(config);
    const absolute = path.join(rootPath, stateFile);
    let parsed: unknown;
    try {
        await documentSafePath(rootPath, stateFile);
        if ((await fs.stat(absolute)).size > 16 * 1024 * 1024) throw new Error('Document state exceeds the metadata limit.');
        parsed = JSON.parse(await fs.readFile(absolute, 'utf8'));
    } catch (error: any) {
        if (error?.code === 'ENOENT') return { stateFile, records: {} };
        throw new Error(`Could not read ${stateFile}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${stateFile} must contain an object.`);
    }
    if (![1, 2].includes((parsed as any).schemaVersion ?? 1)) throw new Error('This document history schema is not supported.');
    const rawRecords = (parsed as Record<string, unknown>).documents;
    if (!rawRecords || typeof rawRecords !== 'object' || Array.isArray(rawRecords)) return { stateFile, records: {} };
    const records: Record<string, DocumentStateRecord> = {};
    for (const [filePath, value] of Object.entries(rawRecords as Record<string, unknown>)) {
        const normalized = normalizedRelativePath(filePath);
        const record = normalizedRecord(value);
        if (normalized && record) records[normalized] = record;
    }
    return { stateFile, records };
}

export async function readDocumentState(rootPath: string, config: any, documents: Map<string, string>): Promise<DocumentStateSnapshot> {
    const { stateFile, records } = await readRecords(rootPath, config);
    const state = emptyState(stateFile);
    state.records = records;
    const collections = documentCollections(config);
    documents.forEach((content, filePath) => {
        const collection = findDocumentCollection(filePath, collections);
        const record = collection ? undefined : records[filePath];
        const checkpoint = record?.checkpoint;
        const contentHash = sourceHash(content);
        const changedSinceStable = record?.stage === 'stable' && !!record.stableContentHash && record.stableContentHash !== contentHash;
        const stableBaselineMissing = record?.stage === 'stable' && !record.stableContentHash;
        const publication = (record?.history || []).filter(item => item.kind === 'publication').sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))[0];
        state.lifecycles[filePath] = {
            mode: collection ? 'draft' : 'formal',
            ...(collection ? { collectionId: collection.id, collectionTitle: collection.title } : {}),
            ...(collection ? {} : { stage: changedSinceStable ? 'revising' : record?.stage || 'draft', changedSinceStable, stableBaselineMissing }),
            ...(checkpoint ? { checkpoint } : {}),
            milestoneCount: record?.history?.length || 0,
            ...(publication ? { publication, changedSincePublication: publication.contentHash !== contentHash } : {}),
            changedSinceCheckpoint: !!checkpoint && checkpoint.contentHash !== contentHash
        };
    });
    state.orphaned = Object.keys(records).filter(filePath => !documents.has(filePath)).sort();
    return state;
}

export async function updateDocumentState(
    rootPath: string,
    config: any,
    documents: Map<string, string>,
    update: DocumentLifecycleUpdate
): Promise<DocumentStateSnapshot> {
    const filePath = normalizedRelativePath(update.filePath);
    const content = documents.get(filePath);
    if (!filePath || content === undefined) throw new Error('The document is not part of the bound Math Workspace project.');
    const stage = update.stage === undefined ? undefined : normalizedStage(update.stage);
    if (documentCollectionForPath(filePath, config)) throw new Error('Draft collections do not use formal document stages or milestones.');
    if (update.stage !== undefined && !stage) throw new Error('The document stage is invalid.');
    if (update.checkpointLabel !== undefined || update.checkpointId !== undefined) throw new Error('Milestones are created by successful publication. Use the publication workflow.');
    if (update.milestone && update.milestone.entry?.kind !== 'publication') throw new Error('Only a published edition can create or restore a milestone.');
    if (!stage && !update.clearCheckpoint && !update.milestone) throw new Error('Choose a document stage or restore a published edition.');

    return withDocumentStateLock(rootPath, async () => {
    if (update.expectedContentHash !== undefined) {
        if (update.expectedContentHash !== sourceHash(content) || documentHash(await fs.readFile(await documentSafePath(rootPath, filePath), 'utf8')) !== update.expectedContentHash) throw new Error('The document changed. Reload before recording its stage or milestone.');
    }

    const { stateFile, records } = await readRecords(rootPath, config);
    const previous = records[filePath] || {};
    const next: DocumentStateRecord = {
        ...previous,
        ...(stage ? { stage } : {}),
        updatedAt: new Date().toISOString()
    };
    if (stage === 'stable') next.stableContentHash = sourceHash(content);
    else if (stage) delete next.stableContentHash;
    if (update.milestone) {
        const { entry, content: priorContent } = update.milestone;
        if (!normalizeMilestone(entry) || documentHash(priorContent) !== entry.contentHash) throw new Error('Historical snapshot identity changed.');
        await saveDocumentSnapshot(rootPath, priorContent);
        const known = (previous.history || []).find(item => item.id === entry.id);
        if (known && JSON.stringify(known) !== JSON.stringify(normalizeMilestone(entry))) throw new Error('The immutable milestone record changed.');
        next.history = known ? previous.history : [...(previous.history || []), entry];
        next.checkpoint = { id: entry.id, label: entry.label, recordedAt: entry.recordedAt, contentHash: entry.contentHash };
    }
    if (update.clearCheckpoint) delete next.checkpoint;
    records[filePath] = next;

    const sorted = Object.fromEntries(Object.entries(records).sort(([left], [right]) => left.localeCompare(right)));
    await writeDocumentRecords(rootPath, stateFile, sorted);
    return readDocumentState(rootPath, config, documents);
    });
}
