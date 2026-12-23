import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const hash = value => createHash('sha256').update(value).digest('hex');
const A = 'h-1111111111111111', B = 'h-2222222222222222', C = 'h-3333333333333333';
const codex = { runtime: 'codex', provider: 'openai', model: 'gpt-6.2-sol', effort: 'max', label: 'GPT-6.2 Sol' };
const agy = { runtime: 'agy', provider: 'agy', model: 'gemini-helium-high', effort: 'high', label: 'Gemini Helium' };
const snippet = (content, filePath = 'book/01.md') => ({ filePath, startLine: 1, endLine: 2, content, fingerprint: hash(content) });
const evidence = () => ({
    fingerprint: hash('evidence'), state: 'current', statement: snippet('For all n : Nat, n = n.'),
    proofs: [snippet('By reflexivity.')], contexts: [], contextPolicy: 'explicit-references', diagnostics: [], definitions: [],
    declarations: [{ key: 'demo::identity', projectKey: 'demo', name: 'identity', qualifiedName: 'Demo.identity', kind: 'theorem',
        elaboratedType: '∀ n : Nat, n = n', evidenceState: 'available', typeDependencies: [], proofDependencies: [], axioms: [],
        source: snippet('theorem identity (n : Nat) : n = n := rfl', 'formal/Demo.lean') }],
    projects: [{ projectKey: 'demo', inputFingerprint: hash('lean-inputs'), freshnessPolicy: 'project-inputs', toolchain: 'lean4', build: { state: 'passed', inputFingerprint: hash('lean-inputs') } }]
});

const checks = (prepared, outcome = 'aligned') => prepared.scopes.map(scope => ({ scope, outcome, summary: 'Examined supplied evidence.',
    findings: outcome === 'difference' ? [{ category: 'statement', severity: 'major', title: 'Conclusion differs', note: 'The proposition is weaker.', references: [prepared.materials[0].id] }] : [] }));

export async function testLeanAiReview() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'math-workspace-ai-review-'));
    const root = await fs.realpath(dir);
    const originalFetch = globalThis.fetch;
    try {
        const bundle = path.join(root, 'test.cjs');
        await build({ stdin: { contents: ['src/lean/lean-ai-review.ts', 'src/lean/lean-ai-review-evidence.ts', 'src/lean/lean-ai-review-service.ts',
            'src/lean/lean-ai-review-store.ts', 'src/reader/web/desktop-lean-review-turn.ts', 'src/reader/web/desktop-lean-review-job.ts']
            .map(file => 'export * from ' + JSON.stringify(path.join(repo, file))).join('\n'), resolveDir: repo },
            bundle: true, platform: 'node', format: 'cjs', outfile: bundle, tsconfig: path.join(repo, 'tsconfig.cli.json'), logLevel: 'silent' });
        const h = require(bundle);
        const base = evidence(), initial = h.aiReviewFingerprints(base);
        const emptyQueue = h.aiReviewQueueStatus(undefined, codex);
        assert.equal(emptyQueue.overall.freshness, 'unreviewed');
        assert.equal(emptyQueue.selected.freshness, 'unreviewed');
        assert.equal(emptyQueue.overall.reviewedModels, 0);
        const changedProof = { ...base, proofs: [snippet('Use the definition of equality.')] };
        const next = h.aiReviewFingerprints(changedProof);
        assert.equal(next.statement, initial.statement); assert.equal(next.trust, initial.trust); assert.notEqual(next.proof, initial.proof);
        const changedStatement = h.aiReviewFingerprints({ ...base, statement: snippet('For every integer, n = n.') });
        assert.notEqual(changedStatement.statement, initial.statement); assert.notEqual(changedStatement.proof, initial.proof);
        const changedBuild = h.aiReviewFingerprints({ ...base, projects: [{ ...base.projects[0], inputFingerprint: hash('other Lean inputs') }] });
        assert.equal(changedBuild.statement, initial.statement); assert.notEqual(changedBuild.proof, initial.proof); assert.notEqual(changedBuild.trust, initial.trust);
        const huge = { ...base, proofs: Array.from({ length: 40 }, () => snippet('数学🧮\\\n'.repeat(4000))) };
        const limited = h.aiReviewMaterials(huge, h.AI_REVIEW_SCOPES);
        assert.ok(JSON.stringify(limited.materials).length <= h.AI_REVIEW_OBJECT_BUDGET + 2);
        assert.ok(limited.omittedMaterials && limited.truncatedMaterials);
        assert.deepEqual(limited.limitedScopes, ['proof']);
        const trustMaterials = h.aiReviewMaterials(base, ['trust']);
        assert.ok(trustMaterials.materials.every(item => ['trust', 'build'].includes(item.kind)));

        await fs.mkdir(path.join(root, '.math-workspace'));
        await fs.writeFile(path.join(root, '.math-workspace/config.json'), '{"lean":{"projects":[]}}');
        await fs.writeFile(path.join(root, 'book.md'), 'Source untouched');
        const byId = new Map([[A, base], [B, base], [C, base]]);
        const response = id => ({ id, projectToken: hash(root), formal: { id, type: 'theorem', title: 'Test', display: 'Theorem', filePath: 'book.md', line: 1 },
            evidence: byId.get(id), review: { freshness: 'unreviewed', changes: [], expectedRevision: 0 } });
        const service = new h.LeanAiReviewService({ get: async (_root, id) => response(id) });
        const prepare = (id, model = codex, mode = 'incremental', extra = {}) => service.prepare(root, { id, model, mode, ...extra });
        const finish = (input, value = checks(input), extra = {}) => service.finish(root, { id: input.id, runId: input.runId, status: 'completed', checks: value, ...extra });
        const first = await prepare(A);
        assert.equal(first.status, 'ready'); assert.deepEqual(first.scopes, [...h.AI_REVIEW_SCOPES]);
        await assert.rejects(() => finish(first, [{ scope: 'statement', outcome: 'aligned', summary: 'Missing other scopes', findings: [] }]), /exactly one/);
        const completed = await finish(first);
        assert.equal(completed.overview.profiles[0].freshness, 'current');
        const selectedCodex = h.aiReviewQueueStatus(completed.overview, codex);
        const selectedAgy = h.aiReviewQueueStatus(completed.overview, agy);
        assert.deepEqual(selectedAgy.overall, selectedCodex.overall);
        assert.equal(selectedAgy.overall.freshness, 'current');
        assert.equal(selectedAgy.overall.outcome, 'aligned');
        assert.equal(selectedAgy.selected.freshness, 'unreviewed');
        assert.equal(selectedAgy.profiles.length, 2);
        assert.equal(completed.overview.profiles.length, 1, 'The pending selected model is only a queue projection.');
        assert.equal(h.aiReviewQueueStatus(completed.overview).overall.freshness, 'current');
        const thirdModel = { ...agy, model: 'gemini-carbon-high', label: 'Gemini Carbon' };
        const known = h.aiReviewQueueStatus(completed.overview, agy, [agy, thirdModel, codex]);
        assert.deepEqual(known.profiles.map(profile => profile.model.model), [agy.model, thirdModel.model, codex.model]);
        assert.deepEqual(known.profiles.map(profile => profile.freshness), ['unreviewed', 'unreviewed', 'current']);
        assert.deepEqual(known.overall, selectedCodex.overall);
        assert.equal((await finish(first)).record.runs.length, 1);
        assert.equal((await prepare(A)).status, 'current');
        assert.deepEqual((await prepare(A, agy)).scopes, [...h.AI_REVIEW_SCOPES]);
        const second = await prepare(A, agy, 'full');
        let projection = await finish(second, checks(second, 'difference'));
        assert.equal(projection.record.runs.length, 2);
        assert.equal(projection.overview.profiles.length, 2); assert.equal(projection.overview.disagreement, true);
        const disputed = h.aiReviewQueueStatus(projection.overview, codex);
        assert.equal(disputed.overall.outcome, 'difference');
        assert.equal(disputed.overall.disagreement, true);
        assert.equal(disputed.selected.outcome, 'aligned');
        assert.equal(disputed.overall.currentModels, 2);

        const [codexRun, agyRun] = projection.record.runs;
        const failedOnly = { ...projection.record, runs: [{ ...agyRun, status: 'failed', checks: [] }] };
        const failedState = h.aiReviewQueueStatus(h.projectAiReviewOverview(failedOnly, initial), agy);
        assert.equal(failedState.overall.freshness, 'unreviewed');
        assert.equal(failedState.selected.lastAttempt.status, 'failed');
        assert.equal(failedState.overall.reviewedModels, 0);
        const failedRetry = { ...projection.record, runs: [codexRun, { ...codexRun, status: 'failed', checks: [] }] };
        const retryState = h.aiReviewQueueStatus(h.projectAiReviewOverview(failedRetry, initial), codex);
        assert.equal(retryState.overall.freshness, 'current');
        assert.equal(retryState.selected.lastAttempt.status, 'failed');

        // A stale proof finding remains in its model history but cannot be
        // presented as a current cross-model discrepancy.
        const proofDifference = { ...agyRun, checks: agyRun.checks.map(check => check.scope === 'proof' ? check : { ...check, outcome: 'aligned', findings: [] }) };
        const staleOnly = { ...projection.record, runs: [proofDifference] };
        const staleState = h.aiReviewQueueStatus(h.projectAiReviewOverview(staleOnly, next), codex);
        assert.equal(staleState.overall.freshness, 'stale');
        assert.deepEqual(staleState.overall.pendingScopes, ['proof']);
        assert.equal(staleState.overall.outcome, 'aligned');
        assert.equal(staleState.profiles[0].outcome, 'difference');
        assert.equal(staleState.profiles[0].currentOutcome, 'aligned');
        const currentAndStale = { ...projection.record, runs: [{ ...codexRun, fingerprints: next }, proofDifference] };
        const currentState = h.aiReviewQueueStatus(h.projectAiReviewOverview(currentAndStale, next), agy);
        assert.equal(currentState.overall.freshness, 'current');
        assert.equal(currentState.overall.outcome, 'aligned');
        assert.equal(currentState.overall.disagreement, false);
        assert.equal(currentState.selected.freshness, 'stale');
        assert.equal(currentState.overall.currentModels, 1);

        // The three current scopes can be covered by different models.
        const distributed = { ...projection.record, runs: [
            codexRun,
            { ...agyRun, fingerprints: { statement: hash('old statement'), proof: next.proof, trust: hash('old trust') } }
        ] };
        const distributedState = h.aiReviewQueueStatus(h.projectAiReviewOverview(distributed, next), agy);
        assert.equal(distributedState.overall.freshness, 'current');
        assert.deepEqual(distributedState.overall.pendingScopes, []);
        assert.equal(distributedState.overall.currentModels, 0);
        assert.equal(distributedState.selected.freshness, 'stale');
        assert.equal(distributedState.overall.outcome, 'difference');

        byId.set(A, changedProof);
        const delta = await prepare(A);
        assert.deepEqual(delta.scopes, ['proof']);
        assert.ok(delta.prior.length === 1);
        // The source can change after preparation, before the model replies.
        byId.set(A, { ...changedProof, proofs: [snippet('Edited during inference.')] });
        projection = await finish(delta);
        assert.equal(projection.record.runs.length, 3);
        assert.deepEqual(projection.overview.profiles[0].pendingScopes, ['proof']);
        assert.equal(projection.record.runs.at(-1).fingerprints.proof, next.proof);
        byId.set(A, changedProof);
        assert.equal((await prepare(A)).status, 'current');
        assert.deepEqual((await prepare(A, agy)).scopes, ['proof']);

        byId.set(B, { ...base, state: 'partial' });
        assert.equal((await prepare(B)).status, 'needs-evidence');
        const partial = await prepare(B, codex, 'full', { afterRefresh: true });
        const partialSaved = await finish(partial);
        assert.ok(partialSaved.record.runs[0].checks.every(item => item.outcome === 'uncertain' && item.limited));
        // A foreign project cannot complete a prepared receipt.
        const other = path.join(root, 'other');
        await fs.mkdir(path.join(other, '.math-workspace'), { recursive: true });
        await fs.writeFile(path.join(other, '.math-workspace/config.json'), '{"lean":{"projects":[]}}');
        const cross = await prepare(C);
        await assert.rejects(() => service.finish(other, { id: C, runId: cross.runId, status: 'completed', checks: checks(cross) }), /another project/);
        const invalid = structuredClone(checks(cross, 'difference'));
        invalid[0].findings[0].references = ['invented'];
        const salvaged = await finish(cross, invalid);
        assert.equal(salvaged.record.runs[0].checks[0].outcome, 'uncertain');
        assert.deepEqual(salvaged.record.runs[0].checks[0].findings[0].references, []);
        assert.equal(salvaged.record.runs[0].checks[0].findings[0].referenceIncomplete, true);
        const cancelled = await prepare(C, codex, 'full');
        await service.finish(root, { id: C, runId: cancelled.runId, status: 'cancelled' });

        // Exercise the queue through the actual job and runtime-turn implementation.
        byId.set(B, base);
        const calls = [], listeners = new Set(), hidden = new Set();
        let turns = 0;
        const bridge = {
            onAgentEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
            async request(method, params) {
                calls.push({ method, params });
                assert.equal(params.reviewProject, root);
                if (method.endsWith('thread/start')) {
                    assert.equal(params.ephemeral, true); assert.equal(params.reviewOnly, true);
                    return { thread: { id: 'native-' + (turns + 1) } };
                }
                if (method.endsWith('turn/start')) {
                    turns++;
                    assert.ok(hidden.has(params.threadId)); assert.equal(params.model, agy.model);
                    const prompt = params.input[0].text;
                    assert.ok(prompt.length <= h.AI_REVIEW_BATCH_BUDGET);
                    const rows = JSON.parse(prompt.split('\nReview inputs: ')[1]);
                    const text = JSON.stringify({ reviews: rows.map(input => ({ id: input.id, checks: checks(input) })) });
                    for (const listener of listeners) listener({ kind: 'notification', runtime: 'agy', projectRoot: root, method: 'turn/completed',
                        params: { threadId: params.threadId, turn: { id: 'turn', status: 'completed', items: [{ id: 'message', type: 'agentMessage', text }] } } });
                    return { turn: { id: 'turn', status: 'inProgress' } };
                }
                return {};
            }
        };
        globalThis.fetch = async (route, options) => {
            const body = options?.body && JSON.parse(options.body);
            const value = route.endsWith('/prepare') ? await service.prepare(root, body) : await service.finish(root, body);
            return new Response(JSON.stringify(value));
        };
        const context = { root, token: 'request-token', projectId: hash(root), language: 'en' };
        const batch = new h.DesktopLeanReviewJob(bridge, hidden, context, agy, 'full', [B, C], () => {}, () => {});
        await batch.run();
        assert.equal(batch.progress.completed, 2);
        assert.equal(turns, 1); assert.equal(listeners.size, 0);
        const [recordB, recordC] = await Promise.all([h.readAiReviewRecord(root, B), h.readAiReviewRecord(root, C)]);
        assert.equal(recordB.runs.at(-1).batchId, recordC.runs.at(-1).batchId);
        assert.equal(recordB.runs.at(-1).batchSize, 2);
        const skipped = new h.DesktopLeanReviewJob(bridge, hidden, context, agy, 'incremental', [B, C], () => {}, () => {});
        await skipped.run();
        assert.equal(skipped.progress.skipped, 2); assert.equal(turns, 1);
        assert.equal(calls.filter(call => call.method === 'review/release').length, 2);
        assert.equal(await fs.readFile(path.join(root, 'book.md'), 'utf8'), 'Source untouched');
        await assert.rejects(() => fs.access(path.join(root, '.math-workspace/lean-reviews')));
        assert.deepEqual(h.parseLeanReviewOutput('\x60\x60\x60json\n{"reviews":[]}\n\x60\x60\x60'), []);
        assert.throws(() => h.parseLeanReviewOutput('{"reviews":[{"id":"x","checks":[]},{"id":"x","checks":[]}]}'), /duplicate/);

        // Tampered/symlinked history must never be followed or silently replaced.
        const file = path.join(root, '.math-workspace/lean-ai-reviews', C + '.json');
        await fs.rename(file, file + '.bak');
        await fs.symlink(path.join(root, 'book.md'), file);
        await assert.rejects(() => h.readAiReviewRecord(root, C), /regular file/);
        assert.equal(await fs.readFile(path.join(root, 'book.md'), 'utf8'), 'Source untouched');
    } finally { globalThis.fetch = originalFetch; await fs.rm(root, { recursive: true, force: true }); }
}
