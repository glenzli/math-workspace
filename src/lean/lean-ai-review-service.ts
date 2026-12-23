import { LeanReviewService } from './lean-review-service';
import { LeanReviewError, reviewHash, validateReviewWorkspace } from './lean-evidence';
import { aiReviewFingerprints, aiReviewMaterials } from './lean-ai-review-evidence';
import { aiReviewModel, appendAiReviewRun, readAiReviewRecord } from './lean-ai-review-store';
import { AI_REVIEW_SCOPES, aiReviewPendingScopes, latestAiReviewChecks, projectAiReviewOverview,
    type AiReviewCheck, type AiReviewDetail, type AiReviewFinding, type AiReviewModel, type AiReviewMode,
    type AiReviewPreparation, type AiReviewPrepared, type AiReviewRun, type AiReviewFingerprints } from './lean-ai-review';
import type { DesktopSessionUsage } from '../desktop/bridge-contract';

const { randomUUID } = require('node:crypto');

interface PendingReview {
    root: string;
    model: AiReviewModel;
    mode: AiReviewMode;
    prepared: AiReviewPrepared;
    strictFingerprint: string;
    fingerprints: AiReviewFingerprints;
    startedAt: string;
}

function text(value: unknown, max: number, label: string): string {
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new LeanReviewError(400, 'Invalid ' + label + '.');
    return value.trim();
}

function parseChecks(input: any, prepared: AiReviewPrepared): AiReviewCheck[] {
    if (!Array.isArray(input) || input.length !== prepared.scopes.length) throw new LeanReviewError(400, 'Every requested review scope needs exactly one conclusion.');
    const material = new Map(prepared.materials.map(item => [item.id, item]));
    return prepared.scopes.map(scope => {
        const rows = input.filter(check => check?.scope === scope);
        if (rows.length !== 1 || !['aligned', 'difference', 'uncertain'].includes(rows[0].outcome)) throw new LeanReviewError(400, 'Invalid review scope or outcome.');
        const check = rows[0], summary = text(check.summary, 2400, 'review summary');
        if (!Array.isArray(check.findings) || check.findings.length > 8) throw new LeanReviewError(400, 'A review scope may have at most eight findings.');
        const findings: AiReviewFinding[] = check.findings.map((finding: any) => {
            if (!['assumption', 'symbol', 'statement', 'scope', 'proof', 'trust', 'other'].includes(finding?.category)
                || !['major', 'minor', 'question'].includes(finding?.severity)) throw new LeanReviewError(400, 'Invalid review finding category or severity.');
            const supplied = Array.isArray(finding.references) ? finding.references : [];
            const known = new Set<string>();
            let referenceIncomplete = !Array.isArray(finding.references);
            for (const reference of supplied) {
                const id = typeof reference === 'string' ? reference.trim() : '';
                if (material.has(id)) known.add(id);
                else referenceIncomplete = true;
            }
            const references = [...known].slice(0, 6).map(id => {
                const item = material.get(id)!;
                return { id, label: item.label, filePath: item.filePath, startLine: item.startLine, declarationKey: item.declarationKey };
            });
            if (known.size > references.length || finding.severity !== 'question' && !references.length) referenceIncomplete = true;
            // Preserve a model's observation for inspection while withholding a
            // definitive discrepancy when it could not cite supplied evidence.
            const severity = references.length ? finding.severity : 'question';
            return { category: finding.category, severity, title: text(finding.title, 300, 'finding title'),
                note: text(finding.note, 2200, 'finding explanation'), references, ...(referenceIncomplete ? { referenceIncomplete: true } : {}) };
        });
        const limited = prepared.limitedScopes.includes(scope);
        let outcome = check.outcome;
        if (findings.some(finding => finding.severity !== 'question')) outcome = 'difference';
        else if (outcome === 'aligned' && (limited || findings.length)) outcome = 'uncertain';
        else if (outcome === 'difference') outcome = 'uncertain';
        return { scope, outcome, summary, findings, ...(limited ? { limited: true } : {}) };
    });
}

function tokenUsage(value: any): DesktopSessionUsage | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const counts = (source: any) => Object.fromEntries(['input', 'output', 'cached', 'cachedWrite', 'reasoning', 'tokens'].flatMap(key =>
        typeof source?.[key] === 'number' && Number.isFinite(source[key]) && source[key] >= 0 ? [[key, source[key]]] : []));
    const last = counts(value.last), total = counts(value.total);
    if (!Object.keys(last).length && !Object.keys(total).length) return undefined;
    return { last, ...(Object.keys(total).length ? { total } : {}) };
}

/** Prepares bounded review inputs from the existing evidence service and binds
 * each result to the exact prepared evidence. The native turn runs separately. */
export class LeanAiReviewService {
    private readonly pending = new Map<string, PendingReview>();

    constructor(private readonly review: LeanReviewService, private readonly onChange?: (root: string, id: string) => void) {}

    async get(rootInput: string, id: unknown, fresh = false): Promise<AiReviewDetail> {
        const root = await validateReviewWorkspace(rootInput), response = await this.review.get(root, id, fresh);
        const record = await readAiReviewRecord(root, response.id), scopeFingerprints = aiReviewFingerprints(response.evidence);
        return { id: response.id, projectToken: response.projectToken, evidenceFingerprint: response.evidence.fingerprint,
            evidenceState: response.evidence.state, scopeFingerprints, overview: projectAiReviewOverview(record, scopeFingerprints), ...(record ? { record } : {}) };
    }

    async prepare(rootInput: string, body: any): Promise<AiReviewPreparation> {
        const root = await validateReviewWorkspace(rootInput), model = aiReviewModel(body?.model);
        if (body?.mode !== 'full' && body?.mode !== 'incremental') throw new LeanReviewError(400, 'Choose full or incremental review.');
        const mode: AiReviewMode = body.mode, response = await this.review.get(root, body.id, true), evidence = response.evidence;
        if (!evidence.declarations.length) return { status: 'unanchored', id: response.id, evidenceState: evidence.state };
        if (!body.afterRefresh && (evidence.state !== 'current' || evidence.projects.some(project => project.build.state !== 'passed'))) return { status: 'needs-evidence', id: response.id, evidenceState: evidence.state };
        const record = await readAiReviewRecord(root, response.id), fingerprints = aiReviewFingerprints(evidence);
        const scopes = mode === 'full' ? [...AI_REVIEW_SCOPES] : aiReviewPendingScopes(record, model, fingerprints);
        if (!scopes.length) return { status: 'current', id: response.id, evidenceState: evidence.state };
        // Prepared receipts are short-lived and project-bound; a renderer crash
        // cannot leave a running AI decision in the on-disk history.
        for (const [key, value] of this.pending) if (Date.now() - Date.parse(value.startedAt) > 60 * 60 * 1000) this.pending.delete(key);
        if (this.pending.size >= 200) throw new LeanReviewError(409, 'Too many reviews are awaiting results.');
        const context = aiReviewMaterials(evidence, scopes);
        const prior = mode === 'incremental' ? [...latestAiReviewChecks(record, model)].flatMap(([scope, { check }]) => scopes.includes(scope)
            ? [{ scope, outcome: check.outcome, summary: check.summary.slice(0, 400) }] : []) : [];
        const runId = randomUUID();
        const prepared: AiReviewPrepared = { status: 'ready', id: response.id, runId, formal: response.formal, evidenceState: evidence.state, scopes,
            ...context, ...(prior.length ? { prior } : {}) };
        this.pending.set(runId, { root, model, mode, prepared, strictFingerprint: evidence.fingerprint, fingerprints, startedAt: new Date().toISOString() });
        return prepared;
    }

    async finish(rootInput: string, body: any): Promise<AiReviewDetail> {
        const root = await validateReviewWorkspace(rootInput);
        const pending = this.pending.get(String(body?.runId || ''));
        if (!pending) {
            const existing = await readAiReviewRecord(root, body?.id);
            if (existing?.runs.some(run => run.id === body.runId)) return this.get(root, existing.formalId, true);
            throw new LeanReviewError(409, 'Review preparation is unavailable in this project.');
        }
        if (pending.root !== root || body.id !== pending.prepared.id) throw new LeanReviewError(409, 'The review belongs to another project or object.');
        if (!['completed', 'failed', 'cancelled'].includes(body?.status)) throw new LeanReviewError(400, 'Invalid review completion status.');
        const { prepared, model } = pending;
        const status: AiReviewRun['status'] = body.status, checks = status === 'completed' ? parseChecks(body.checks, prepared) : [];
        const usage = tokenUsage(body.usage);
        const fingerprints = Object.fromEntries(prepared.scopes.map(scope => [scope, pending.fingerprints[scope]]));
        const run: AiReviewRun = {
            id: prepared.runId, model, mode: pending.mode, startedAt: pending.startedAt, finishedAt: new Date().toISOString(), status,
            evidenceFingerprint: pending.strictFingerprint, evidenceState: prepared.evidenceState, fingerprints, scopes: prepared.scopes, checks,
            limitedScopes: prepared.limitedScopes, omittedMaterials: prepared.omittedMaterials, truncatedMaterials: prepared.truncatedMaterials,
            ...(typeof body.batchId === 'string' && /^[a-f0-9-]{36}$/.test(body.batchId) ? { batchId: body.batchId } : {}),
            ...(Number.isSafeInteger(body.batchSize) && body.batchSize >= 1 && body.batchSize <= 3 ? { batchSize: body.batchSize } : {}),
            ...(usage ? { batchUsage: usage } : {}),
            ...(typeof body.error === 'string' ? { error: body.error.slice(0, 1200) } : {})
        };
        const record = await appendAiReviewRun(root, prepared.id, run);
        this.pending.delete(prepared.runId);
        this.onChange?.(root, prepared.id);
        // If the source changed during the native turn, the saved run still
        // refers to the prepared fingerprints. The current projection stales it.
        try { return await this.get(root, prepared.id, true); }
        catch (error) {
            if (error instanceof LeanReviewError && error.status === 404) {
                return { id: prepared.id, projectToken: reviewHash(root), evidenceFingerprint: '', evidenceState: 'unavailable',
                    record,
                    overview: { profiles: [], disagreement: false } };
            }
            throw error;
        }
    }
}
