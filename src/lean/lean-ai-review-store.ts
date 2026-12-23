import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { formalReviewId, LeanReviewError, reviewSafePath } from './lean-evidence';
import { AI_REVIEW_SCOPES, type AiReviewModel, type AiReviewRecord, type AiReviewRun } from './lean-ai-review';

const fsApi = require('node:fs/promises');
const MAX_BYTES = 8 * 1024 * 1024;

export function aiReviewModel(value: any): AiReviewModel {
    const field = (input: unknown, max: number, optional = false): string => {
        if (typeof input !== 'string' || input.length > max || (!optional && !input.trim()) || /[\r\n\x00]/.test(input)) throw new LeanReviewError(400, 'Invalid review model.');
        return input;
    };
    if (value?.runtime !== 'codex' && value?.runtime !== 'agy') throw new LeanReviewError(400, 'Choose a review runtime.');
    return { runtime: value.runtime, provider: field(value.provider, 128, true), model: field(value.model, 128), effort: field(value.effort, 40, true),
        label: field(value.label, 180) };
}

async function directory(root: string, create = false): Promise<string | undefined> {
    const metadata = (await reviewSafePath(root, '.math-workspace'))!, dir = path.join(metadata, 'lean-ai-reviews');
    try {
        if (!(await fsApi.lstat(dir)).isDirectory()) throw new LeanReviewError(409, 'AI review metadata must be a real directory.');
    } catch (error: any) {
        if (error?.code !== 'ENOENT') throw error;
        if (create) await fs.mkdir(dir, { recursive: true });
        else return undefined;
    }
    return reviewSafePath(root, path.relative(root, dir), true);
}

function validRun(run: AiReviewRun): boolean {
    aiReviewModel(run.model);
    return typeof run.id === 'string' && /^[a-f0-9-]{36}$/.test(run.id) && ['full', 'incremental'].includes(run.mode)
        && Number.isFinite(Date.parse(run.startedAt)) && Number.isFinite(Date.parse(run.finishedAt))
        && ['completed', 'failed', 'cancelled'].includes(run.status) && /^[a-f0-9]{64}$/.test(run.evidenceFingerprint)
        && ['current', 'stale', 'partial', 'unavailable'].includes(run.evidenceState)
        && Array.isArray(run.scopes) && run.scopes.every(scope => AI_REVIEW_SCOPES.includes(scope) && /^[a-f0-9]{64}$/.test(run.fingerprints?.[scope] || ''))
        && Array.isArray(run.checks) && run.checks.every(check => run.scopes.includes(check.scope) && ['aligned', 'difference', 'uncertain'].includes(check.outcome)
            && typeof check.summary === 'string' && Array.isArray(check.findings))
        && Array.isArray(run.limitedScopes);
}

export async function readAiReviewRecord(root: string, idInput: unknown): Promise<AiReviewRecord | undefined> {
    const id = formalReviewId(idInput), dir = await directory(root);
    if (!dir) return undefined;
    const file = path.join(dir, id + '.json');
    try {
        const stat = await fsApi.lstat(file);
        if (!stat.isFile() || stat.size > MAX_BYTES) throw new LeanReviewError(409, 'AI review history must be a bounded regular file.');
    } catch (error: any) { if (error?.code === 'ENOENT') return undefined; throw error; }
    try {
        const record = JSON.parse(await fs.readFile(file, 'utf8')) as AiReviewRecord;
        if (record.schemaVersion !== 1 || record.formalId !== id || !Number.isSafeInteger(record.revision)
            || record.revision < 1 || !Array.isArray(record.runs) || new Set(record.runs.map(run => run.id)).size !== record.runs.length
            || !record.runs.every(validRun)) throw new Error();
        return record;
    } catch (_error) { throw new LeanReviewError(409, 'AI review history is malformed; its bytes were preserved.'); }
}

/** Append immutable run history under the object-local lock. A replayed run ID
 * is idempotent. Existing review history never gets overwritten or evicted. */
export async function appendAiReviewRun(root: string, idInput: unknown, run: AiReviewRun): Promise<AiReviewRecord> {
    const id = formalReviewId(idInput), dir = (await directory(root, true))!, lockPath = path.join(dir, id + '.lock');
    if (!validRun(run)) throw new LeanReviewError(400, 'Invalid AI review run.');
    let lock: any;
    for (let attempt = 0; attempt < 8; attempt++) {
        try { lock = await fsApi.open(lockPath, 'wx', 0o600); break; }
        catch (error: any) {
            if (error?.code !== 'EEXIST') throw error;
            if (attempt === 7) throw new LeanReviewError(409, 'Another review history write is in progress. Retry the save.');
            await new Promise(resolve => setTimeout(resolve, 40));
        }
    }
    let temporary = '';
    try {
        const record = await readAiReviewRecord(root, id) || { schemaVersion: 1 as const, formalId: id, revision: 0, runs: [] };
        if (record.runs.some(item => item.id === run.id)) return record;
        record.runs.push(run); record.revision++;
        const bytes = JSON.stringify(record, null, 2) + '\n';
        if (Buffer.byteLength(bytes) > MAX_BYTES) throw new LeanReviewError(409, 'AI review history reached its local file limit. Existing history was preserved.');
        temporary = path.join(dir, '.' + id + '-' + crypto.randomBytes(8).toString('hex') + '.tmp');
        const file = await fsApi.open(temporary, 'wx', 0o600);
        try { await file.writeFile(bytes, 'utf8'); await file.sync(); } finally { await file.close(); }
        await fsApi.rename(temporary, path.join(dir, id + '.json'));
        return record;
    } finally {
        if (temporary) await fs.rm(temporary, { force: true });
        await lock.close(); await fs.rm(lockPath, { force: true });
    }
}
