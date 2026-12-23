import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { withReaderStateLock, writeReaderState } from './local-state';
import { distinctSeminarModels, recoverSeminarMessage, seminarBudget, seminarCalls, seminarSummary, SEMINAR_INPUT_LIMIT, SEMINAR_SOURCE_LIMIT, SEMINAR_MESSAGE_LIMIT, SEMINAR_ARGUMENT_LIMIT,
    type SeminarRecord, type SeminarModel, type SeminarSummary, type SeminarMessage } from '../desktop/seminar';

const fileSystem = require('node:fs/promises');
const { constants } = require('node:fs');
export const SEMINAR_RECORD_BYTES = 8 * 1024 * 1024;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class SeminarStoreError extends Error {
    constructor(readonly status: number, message: string) { super(message); }
}

function seminarId(input: unknown): string {
    if (typeof input !== 'string' || !ID.test(input)) throw new SeminarStoreError(400, 'Invalid seminar ID.');
    return input;
}
function text(value: unknown, limit: number, optional = false): boolean {
    return typeof value === 'string' && value.length <= limit && (optional || !!value.trim()) && !value.includes('\0');
}
function model(value: any): value is SeminarModel {
    return (value?.runtime === 'codex' || value?.runtime === 'agy') && text(value.model, 160) && text(value.provider, 128, true)
        && text(value.label, 180) && text(value.effort, 40, true);
}
function sameModel(a: SeminarModel, b: SeminarModel): boolean {
    return a.runtime === b.runtime && a.provider === b.provider && a.model === b.model && a.effort === b.effort && a.label === b.label;
}
function validUsage(value: any): boolean {
    const counts = (row: any) => !!row && typeof row === 'object' && !Array.isArray(row)
        && Object.entries(row).every(([key, count]) => ['input', 'output', 'cached', 'cachedWrite', 'reasoning', 'tokens'].includes(key)
            && typeof count === 'number' && Number.isFinite(count) && count >= 0);
    const number = (item: any) => item === undefined || typeof item === 'number' && Number.isFinite(item) && item >= 0;
    return value === undefined || counts(value?.last) && (value.total === undefined || counts(value.total)) && number(value.used) && number(value.window);
}

function validSource(value: any): boolean {
    return value === undefined || text(value?.filePath, 1000) && !path.isAbsolute(value.filePath) && !/^[A-Za-z]:/.test(value.filePath)
        && !value.filePath.split(/[\\/]/).includes('..') && Number.isSafeInteger(value.startLine) && Number.isSafeInteger(value.endLine)
        && value.startLine > 0 && value.endLine >= value.startLine && text(value.title, 200) && text(value.text, SEMINAR_SOURCE_LIMIT)
        && (value.formalId === undefined || text(value.formalId, 160)) && (value.formulaId === undefined || text(value.formulaId, 160));
}
function preservesMessage(previous: SeminarMessage, next: SeminarMessage): boolean {
    if (JSON.stringify(previous) === JSON.stringify(next)) return true;
    if (previous.role === 'user' || next.role === 'user') return false;
    if (previous.status === 'pending') return previous.id === next.id && previous.role === next.role && previous.cycle === next.cycle
        && previous.phase === next.phase && previous.round === next.round && previous.at === next.at && sameModel(previous.model, next.model)
        && JSON.stringify(previous.respondsTo) === JSON.stringify(next.respondsTo);
    const recovered = recoverSeminarMessage(previous);
    return !!recovered && JSON.stringify(recovered) === JSON.stringify(next);
}

function recordInput(value: any): SeminarRecord {
    if (value?.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 || !ID.test(value.id || '')
        || !text(value.title, 80) || !Number.isFinite(Date.parse(value.createdAt)) || !Number.isFinite(Date.parse(value.updatedAt))
        || !['running', 'concluded', 'awaiting-user', 'budget', 'stopped', 'failed'].includes(value.status)
        || !model(value.models?.primary) || !model(value.models?.auxiliary) || !distinctSeminarModels(value.models.primary, value.models.auxiliary)
        || !Array.isArray(value.messages) || !value.messages.length || value.messages.length > 200
        || value.messages.some(item => !item || typeof item !== 'object') || !seminarBudget(value.budget, seminarCalls(value)) || value.error !== undefined && !text(value.error, 2000, true)) {
        throw new SeminarStoreError(400, 'Invalid seminar record.');
    }
    let cycle = 0;
    const ids = new Set<string>();
    for (const item of value.messages) {
        if (!item || !ID.test(item.id || '') || ids.has(item.id) || !Number.isFinite(Date.parse(item.at))) throw new SeminarStoreError(400, 'Invalid seminar message identity.');
        ids.add(item.id);
        if (item.role === 'user') {
            if (item.status !== 'completed' || item.cycle !== ++cycle || !text(item.text, SEMINAR_INPUT_LIMIT) || !validSource(item.source)
                || item.recipient !== undefined && (cycle === 1 || !['primary', 'auxiliary'].includes(item.recipient))) throw new SeminarStoreError(400, 'Invalid seminar user message.');
            continue;
        }
        if ((item.role !== 'primary' && item.role !== 'auxiliary') || !cycle || !Number.isSafeInteger(item.cycle) || item.cycle < 1 || item.cycle > cycle || !Number.isSafeInteger(item.round) || item.round < 0
            || !['opening', 'decision', 'response', 'intervention', 'direct'].includes(item.phase)
            || ['opening', 'intervention', 'direct'].includes(item.phase) && item.round !== 0
            || item.phase === 'decision' && item.role !== 'primary' || item.phase === 'response' && item.role !== 'auxiliary'
            || !model(item.model) || !sameModel(item.model, value.models[item.role])
            || !['pending', 'completed', 'cancelled', 'failed'].includes(item.status) || item.status === 'pending' && value.status !== 'running'
            || !text(item.text, SEMINAR_MESSAGE_LIMIT, item.status !== 'completed') || !validUsage(item.usage)
            || item.error !== undefined && !text(item.error, 2000, true) || item.handoff !== undefined && !text(item.handoff, SEMINAR_ARGUMENT_LIMIT)
            || item.finishedAt !== undefined && !Number.isFinite(Date.parse(item.finishedAt))
            || item.rawResponse !== undefined && (item.status !== 'completed' || !text(item.rawResponse, SEMINAR_MESSAGE_LIMIT))
            || item.respondsTo !== undefined && (!Array.isArray(item.respondsTo) || !item.respondsTo.length || item.respondsTo.at(-1) !== item.cycle
                || item.respondsTo.some((version, index) => !Number.isSafeInteger(version) || version < 1 || version > item.cycle || index > 0 && item.respondsTo[index - 1] >= version))
            || item.status === 'completed' && !item.handoff) throw new SeminarStoreError(400, 'Invalid seminar model contribution.');
        if (item.status === 'completed' && item.phase === 'decision') {
            if (!['consult', 'conclude', 'ask_user'].includes(item.decision?.action) || !text(item.decision.rationale, 1800)
                || !text(item.decision.question, 1800, item.decision.action === 'conclude')) throw new SeminarStoreError(400, 'Invalid seminar moderator decision.');
        } else if (item.decision !== undefined) throw new SeminarStoreError(400, 'Invalid seminar decision placement.');
    }
    return value;
}

async function directory(root: string, create = false): Promise<string | undefined> {
    const metadata = path.join(await fs.realpath(root), '.math-workspace');
    if (!(await fileSystem.lstat(metadata)).isDirectory()) throw new SeminarStoreError(409, 'Workspace metadata must be a real directory.');
    const dir = path.join(metadata, 'seminars');
    try {
        if (!(await fileSystem.lstat(dir)).isDirectory()) throw new SeminarStoreError(409, 'Seminar history must be a real directory.');
    } catch (error: any) {
        if (error?.code !== 'ENOENT') throw error;
        if (!create) return undefined;
        await fs.mkdir(dir, { recursive: true });
        if (!(await fileSystem.lstat(dir)).isDirectory()) throw new SeminarStoreError(409, 'Seminar history must be a real directory.');
    }
    return dir;
}

async function readRecord(dir: string, id: string): Promise<SeminarRecord | undefined> {
    const filename = path.join(dir, id + '.json');
    let handle: any;
    try {
        if (!(await fileSystem.lstat(filename)).isFile()) throw new SeminarStoreError(409, 'Seminar history must be a regular file.');
        handle = await fileSystem.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > SEMINAR_RECORD_BYTES) throw new SeminarStoreError(409, 'Seminar history exceeds its local file limit.');
        const value = recordInput(JSON.parse(await handle.readFile('utf8')));
        if (value.id !== id || value.revision < 1) throw new Error('Invalid stored identity.');
        return value;
    } catch (error: any) {
        if (error?.code === 'ENOENT') return undefined;
        if (error instanceof SeminarStoreError && error.status === 409) throw error;
        throw new SeminarStoreError(409, 'Seminar history cannot be read; existing bytes were preserved.');
    } finally { if (handle) await handle.close(); }
}

export async function getSeminar(root: string, input: unknown): Promise<SeminarRecord | undefined> {
    const id = seminarId(input), dir = await directory(root);
    return dir ? readRecord(dir, id) : undefined;
}

export async function listSeminars(root: string): Promise<{ seminars: SeminarSummary[]; unavailable: string[] }> {
    const dir = await directory(root), seminars: SeminarSummary[] = [], unavailable: string[] = [];
    if (dir) for (const filename of await fs.readdir(dir)) {
        const id = filename.endsWith('.json') ? filename.slice(0, -5) : '';
        if (!ID.test(id)) continue;
        try { const value = await readRecord(dir, id); if (value) seminars.push(seminarSummary(value)); }
        catch { unavailable.push(id); }
    }
    seminars.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    return { seminars, unavailable };
}

/** Revision checks prevent two Reader processes from replacing one another's history. */
export async function saveSeminar(root: string, input: unknown, current: () => boolean = () => true): Promise<SeminarRecord> {
    const value = recordInput(input), dir = (await directory(root, true))!, id = seminarId(value.id);
    const filename = path.join(dir, id + '.json');
    return withReaderStateLock(filename, async () => {
        const previous = await readRecord(dir, id);
        if ((previous?.revision || 0) !== value.revision) throw new SeminarStoreError(409, 'Seminar changed in another window. Reload it before retrying.');
        if (previous && (previous.createdAt !== value.createdAt || previous.title !== value.title || !sameModel(previous.models.primary, value.models.primary)
            || !sameModel(previous.models.auxiliary, value.models.auxiliary) || value.messages.length < previous.messages.length
            || previous.messages.some((message, index) => !preservesMessage(message, value.messages[index])))) throw new SeminarStoreError(409, 'Existing seminar contributions cannot be overwritten.');
        if (!current()) throw new SeminarStoreError(409, 'The seminar project changed.');
        const saved = { ...value, revision: value.revision + 1 };
        if (Buffer.byteLength(JSON.stringify(saved, null, 2)) + 1 > SEMINAR_RECORD_BYTES) throw new SeminarStoreError(409, 'Seminar record exceeds its local file limit.');
        await writeReaderState(filename, saved);
        return saved;
    });
}
