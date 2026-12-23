import type { AgentRuntime, DesktopSessionUsage } from '../desktop/bridge-contract';
import type { EvidenceState, LeanReviewResponse } from './lean-review';

export const AI_REVIEW_SCOPES = ['statement', 'proof', 'trust'] as const;
export const AI_REVIEW_OBJECT_BUDGET = 10_000;
export const AI_REVIEW_BATCH_BUDGET = 26_000;
export const AI_REVIEW_BATCH_OBJECTS = 3;
export type AiReviewScope = typeof AI_REVIEW_SCOPES[number];
export type AiReviewOutcome = 'aligned' | 'difference' | 'uncertain';
export type AiReviewMode = 'full' | 'incremental';
export type AiReviewFingerprints = Record<AiReviewScope, string>;

export interface AiReviewModel {
    runtime: AgentRuntime;
    provider: string;
    model: string;
    effort: string;
    label: string;
}

export interface AiReviewReference {
    id: string;
    label: string;
    filePath?: string;
    startLine?: number;
    declarationKey?: string;
}

export interface AiReviewMaterial extends AiReviewReference {
    kind: string;
    text: string;
    scopes: AiReviewScope[];
    truncated?: boolean;
}

export interface AiReviewFinding {
    category: 'assumption' | 'symbol' | 'statement' | 'scope' | 'proof' | 'trust' | 'other';
    severity: 'major' | 'minor' | 'question';
    title: string;
    note: string;
    references: AiReviewReference[];
    referenceIncomplete?: boolean;
}

export interface AiReviewCheck {
    scope: AiReviewScope;
    outcome: AiReviewOutcome;
    summary: string;
    findings: AiReviewFinding[];
    limited?: boolean;
}

export interface AiReviewRun {
    id: string;
    model: AiReviewModel;
    mode: AiReviewMode;
    startedAt: string;
    finishedAt: string;
    status: 'completed' | 'failed' | 'cancelled';
    evidenceFingerprint: string;
    evidenceState: EvidenceState;
    fingerprints: Partial<AiReviewFingerprints>;
    scopes: AiReviewScope[];
    checks: AiReviewCheck[];
    limitedScopes: AiReviewScope[];
    omittedMaterials: number;
    truncatedMaterials: number;
    batchId?: string;
    batchSize?: number;
    batchUsage?: DesktopSessionUsage;
    error?: string;
}

export interface AiReviewRecord {
    schemaVersion: 1;
    formalId: string;
    revision: number;
    runs: AiReviewRun[];
}

export interface AiReviewProfileSummary {
    model: AiReviewModel;
    freshness: 'current' | 'stale' | 'unreviewed';
    outcome?: AiReviewOutcome;
    /** Conclusion of the latest checks whose scope fingerprints still match. */
    currentOutcome?: AiReviewOutcome;
    pendingScopes: AiReviewScope[];
    findings: number;
    limited: boolean;
    reviewedAt?: string;
    lastAttempt?: Pick<AiReviewRun, 'status' | 'finishedAt'>;
}

export interface AiReviewOverview {
    profiles: AiReviewProfileSummary[];
    disagreement: boolean;
}

export interface AiReviewOverallSummary {
    freshness: AiReviewProfileSummary['freshness'];
    outcome?: AiReviewOutcome;
    pendingScopes: AiReviewScope[];
    reviewedModels: number;
    currentModels: number;
    disagreement: boolean;
}

export interface AiReviewQueueStatus {
    overall: AiReviewOverallSummary;
    profiles: AiReviewProfileSummary[];
    selected?: AiReviewProfileSummary;
}

export interface AiReviewDetail {
    id: string;
    projectToken: string;
    evidenceFingerprint: string;
    evidenceState: EvidenceState;
    scopeFingerprints?: AiReviewFingerprints;
    overview: AiReviewOverview;
    record?: AiReviewRecord;
}

export interface AiReviewPrepared {
    status: 'ready';
    id: string;
    runId: string;
    formal: LeanReviewResponse['formal'];
    evidenceState: EvidenceState;
    scopes: AiReviewScope[];
    materials: AiReviewMaterial[];
    limitedScopes: AiReviewScope[];
    omittedMaterials: number;
    truncatedMaterials: number;
    prior?: Array<{ scope: AiReviewScope; outcome: AiReviewOutcome; summary: string }>;
}

export type AiReviewPreparation = AiReviewPrepared | {
    status: 'needs-evidence' | 'current' | 'unanchored';
    id: string;
    evidenceState: EvidenceState;
};

export function aiReviewModelKey(model: AiReviewModel): string {
    return JSON.stringify([model.runtime, model.provider, model.model, model.effort]);
}

export function latestAiReviewChecks(record: AiReviewRecord | undefined, model: AiReviewModel): Map<AiReviewScope, { run: AiReviewRun; check: AiReviewCheck }> {
    const checks = new Map<AiReviewScope, { run: AiReviewRun; check: AiReviewCheck }>();
    for (const run of record?.runs || []) {
        if (run.status !== 'completed' || aiReviewModelKey(run.model) !== aiReviewModelKey(model)) continue;
        for (const check of run.checks) checks.set(check.scope, { run, check });
    }
    return checks;
}

export function aiReviewPendingScopes(record: AiReviewRecord | undefined, model: AiReviewModel, fingerprints: AiReviewFingerprints): AiReviewScope[] {
    const latest = latestAiReviewChecks(record, model);
    return AI_REVIEW_SCOPES.filter(scope => latest.get(scope)?.run.fingerprints[scope] !== fingerprints[scope]);
}

function combinedOutcome(outcomes: Array<AiReviewOutcome | undefined>): AiReviewOutcome | undefined {
    if (outcomes.includes('difference')) return 'difference';
    if (outcomes.includes('uncertain')) return 'uncertain';
    return outcomes.includes('aligned') ? 'aligned' : undefined;
}

export function projectAiReviewOverview(record: AiReviewRecord | undefined, fingerprints: AiReviewFingerprints): AiReviewOverview {
    const models = new Map<string, AiReviewRun>();
    for (const run of record?.runs || []) models.set(aiReviewModelKey(run.model), run);
    const currentByScope = new Map<AiReviewScope, Set<AiReviewOutcome>>(AI_REVIEW_SCOPES.map(scope => [scope, new Set<AiReviewOutcome>()]));
    const profiles = [...models.values()].map(lastAttempt => {
        const model = lastAttempt.model;
        const latest = latestAiReviewChecks(record, model), checks = [...latest.values()];
        const pendingScopes = AI_REVIEW_SCOPES.filter(scope => latest.get(scope)?.run.fingerprints[scope] !== fingerprints[scope]);
        const current = checks.filter(({ run, check }) => run.fingerprints[check.scope] === fingerprints[check.scope]);
        for (const { check } of current) currentByScope.get(check.scope)!.add(check.outcome);
        const freshness: AiReviewProfileSummary['freshness'] = !latest.size ? 'unreviewed' : pendingScopes.length ? 'stale' : 'current';
        return { model, freshness, pendingScopes, outcome: combinedOutcome(checks.map(({ check }) => check.outcome)),
            currentOutcome: combinedOutcome(current.map(({ check }) => check.outcome)),
            findings: checks.reduce((sum, { check }) => sum + check.findings.length, 0),
            limited: checks.some(({ check }) => !!check.limited), reviewedAt: checks.map(({ run }) => run.finishedAt).sort().at(-1),
            lastAttempt: { status: lastAttempt.status, finishedAt: lastAttempt.finishedAt } };
    });
    const disagreement = [...currentByScope.values()].some(outcomes => outcomes.has('aligned') && outcomes.has('difference'));
    return { profiles, disagreement };
}

/** Overall coverage uses all recorded models. The selected model can be
 * awaiting its first review without affecting that coverage. */
export function aiReviewQueueStatus(overview?: AiReviewOverview, selectedModel?: AiReviewModel, knownModels: readonly AiReviewModel[] = []): AiReviewQueueStatus {
    const recorded = overview?.profiles || [];
    const reviewed = recorded.filter(profile => profile.freshness !== 'unreviewed');
    const pendingScopes = AI_REVIEW_SCOPES.filter(scope => !reviewed.some(profile => !profile.pendingScopes.includes(scope)));
    const freshness = !reviewed.length ? 'unreviewed' : pendingScopes.length ? 'stale' : 'current';
    const overall: AiReviewOverallSummary = {
        freshness, pendingScopes, outcome: combinedOutcome(reviewed.map(profile =>
            profile.currentOutcome ?? (profile.freshness === 'current' ? profile.outcome : undefined))),
        reviewedModels: reviewed.length, currentModels: reviewed.filter(profile => profile.freshness === 'current').length,
        disagreement: !!overview?.disagreement
    };
    const models = new Map<string, AiReviewModel>();
    const byModel = new Map(recorded.map(profile => [aiReviewModelKey(profile.model), profile]));
    for (const model of [...knownModels, ...recorded.map(profile => profile.model), ...(selectedModel ? [selectedModel] : [])]) {
        if (!models.has(aiReviewModelKey(model))) models.set(aiReviewModelKey(model), model);
    }
    const profiles: AiReviewProfileSummary[] = [...models].map(([key, model]) => byModel.get(key) ||
        { model, freshness: 'unreviewed', pendingScopes: [...AI_REVIEW_SCOPES], findings: 0, limited: false });
    const selectedKey = selectedModel && aiReviewModelKey(selectedModel);
    return { overall, profiles, selected: profiles.find(profile => aiReviewModelKey(profile.model) === selectedKey) };
}
