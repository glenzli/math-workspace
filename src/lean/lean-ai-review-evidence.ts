import { reviewHash } from './lean-evidence';
import type { DeclarationEvidence, LeanReviewEvidence, SourceSnippet } from './lean-review';
import { AI_REVIEW_OBJECT_BUDGET, AI_REVIEW_SCOPES, type AiReviewFingerprints, type AiReviewMaterial, type AiReviewScope } from './lean-ai-review';

const digest = (value: unknown) => reviewHash(JSON.stringify(value));

/** Separate the inputs checked by each part of a review. Project inputs are
 * conservative for proof/trust, where an unexpanded dependency may matter. */
export function aiReviewFingerprints(evidence: LeanReviewEvidence): AiReviewFingerprints {
    const source = (item: SourceSnippet) => [item.filePath, item.fingerprint, !!item.truncated];
    const types = (item: DeclarationEvidence) => [item.key, item.kind, item.elaboratedType,
        item.evidenceState === 'available' ? undefined : item.source?.fingerprint, item.typeDependencies, item.evidenceState, !!item.truncated];
    const definitions = evidence.definitions.map(item => [types(item), item.value, item.source && source(item.source)]);
    const environment = evidence.projects.map(item => [item.projectKey, item.toolchain, item.target, item.module, item.inputFingerprint, item.build.state, item.build.inputFingerprint]);
    const statement = digest([source(evidence.statement), evidence.contexts.map(source), evidence.contextPolicy, evidence.contextInputFingerprint,
        evidence.declarations.map(types), definitions, evidence.projects.map(item => [item.projectKey, item.toolchain, item.target]),
        evidence.state]);
    const proof = digest([statement, evidence.proofs.map(source), evidence.declarations.map(item => [item.key, item.source && source(item.source),
        item.proofDependencies, item.compiledSource, item.axioms, item.evidenceState, item.truncated]), environment]);
    const trust = digest([environment, evidence.state, evidence.declarations.map(item => [item.key, item.evidenceState, item.axioms,
        item.typeDependencies, item.proofDependencies, item.compiledSource, item.truncated])]);
    return { statement, proof, trust };
}

/** Only the scopes being reviewed contribute context. Shared source is sent
 * once per object; exact truncated/omitted material is identified explicitly. */
export function aiReviewMaterials(evidence: LeanReviewEvidence, scopes: AiReviewScope[]): {
    materials: AiReviewMaterial[]; limitedScopes: AiReviewScope[]; omittedMaterials: number; truncatedMaterials: number;
} {
    const all: AiReviewMaterial[] = [];
    const limited = new Set<AiReviewScope>();
    let materialNumber = 0;
    const add = (material: Omit<AiReviewMaterial, 'id' | 'scopes'>, relevant: AiReviewScope[]) => {
        const id = 'm' + ++materialNumber;
        const selected = scopes.filter(scope => relevant.includes(scope));
        if (selected.length) all.push({ ...material, id, scopes: selected });
    };
    const snippet = (kind: string, item: SourceSnippet, relevant: AiReviewScope[]) => add({
        kind, label: item.filePath + ':' + item.startLine + '–' + item.endLine, text: item.content, filePath: item.filePath,
        startLine: item.startLine, truncated: !!item.truncated
    }, relevant);
    snippet('statement', evidence.statement, ['statement', 'proof']);
    for (const declaration of evidence.declarations) {
        add({ kind: 'elaborated-type', label: declaration.qualifiedName, declarationKey: declaration.key,
            filePath: declaration.source?.filePath, startLine: declaration.source?.startLine,
            text: JSON.stringify({ type: declaration.elaboratedType, kind: declaration.kind, state: declaration.evidenceState,
                typeDependencies: declaration.typeDependencies, diagnostic: declaration.diagnostic }), truncated: declaration.truncated }, ['statement', 'proof']);
        add({ kind: 'trust', label: declaration.qualifiedName, declarationKey: declaration.key,
            text: JSON.stringify({ state: declaration.evidenceState, axioms: declaration.axioms, typeDependencies: declaration.typeDependencies,
                proofDependencies: declaration.proofDependencies, module: declaration.module }), truncated: declaration.truncated }, ['proof', 'trust']);
    }
    add({ kind: 'build', label: 'Lean environment', text: JSON.stringify({ state: evidence.state,
        projects: evidence.projects.map(project => ({ key: project.projectKey, toolchain: project.toolchain, target: project.target, build: project.build.state, diagnostic: project.diagnostic })),
        diagnostics: evidence.diagnostics }) }, ['trust']);
    for (const proof of evidence.proofs) snippet('proof', proof, ['proof']);
    for (const declaration of evidence.declarations) if (declaration.source) {
        add({ kind: 'lean-source', label: declaration.qualifiedName, declarationKey: declaration.key,
            text: declaration.source.content, filePath: declaration.source.filePath, startLine: declaration.source.startLine,
            truncated: declaration.source.truncated }, declaration.evidenceState === 'available' ? ['proof'] : ['statement', 'proof']);
    }
    for (const context of evidence.contexts) snippet('context', context, ['statement', 'proof']);
    for (const definition of evidence.definitions) add({ kind: 'definition', label: definition.qualifiedName, declarationKey: definition.key,
        filePath: definition.source?.filePath, startLine: definition.source?.startLine,
        text: JSON.stringify({ source: definition.source?.content, type: definition.elaboratedType, value: definition.value, state: definition.evidenceState }),
        truncated: definition.truncated || definition.source?.truncated }, ['statement', 'proof']);

    if (evidence.state !== 'current' || evidence.declarations.some(item => !item.elaboratedType)) for (const scope of scopes) limited.add(scope);
    if (evidence.contextPolicy === 'workspace-markdown') for (const scope of ['statement', 'proof'] as const) if (scopes.includes(scope)) limited.add(scope);
    if (evidence.projects.some(project => project.build.state !== 'passed') && scopes.includes('trust')) limited.add('trust');
    let remaining = AI_REVIEW_OBJECT_BUDGET, omittedMaterials = 0, truncatedMaterials = 0;
    const materials: AiReviewMaterial[] = [];
    for (const item of all) {
        // Account for the serialized label and JSON escaping as well as text.
        const overhead = JSON.stringify({ ...item, text: '' }).length + 2;
        if (remaining < overhead + 100 || materials.length >= 30) {
            omittedMaterials++; item.scopes.forEach(scope => limited.add(scope)); continue;
        }
        const maximum = Math.min(3600, remaining - overhead - 32);
        let text = item.text, truncated = !!item.truncated;
        if (JSON.stringify(text).length > maximum) {
            const marker = '\n[… excerpt incomplete …]\n';
            let half = Math.max(0, Math.floor((maximum - marker.length - 4) / 2));
            do {
                text = item.text.slice(0, half).replace(/[\uD800-\uDBFF]$/, '') + marker
                    + (half ? item.text.slice(-half).replace(/^[\uDC00-\uDFFF]/, '') : '');
                half = Math.floor(half * 0.7);
            } while (JSON.stringify(text).length > maximum && half > 0);
            truncated = true;
        }
        const chosen = { ...item, text, ...(truncated ? { truncated: true } : {}) };
        const size = JSON.stringify(chosen).length + 2;
        if (size > remaining) { omittedMaterials++; item.scopes.forEach(scope => limited.add(scope)); continue; }
        remaining -= size;
        materials.push(chosen);
        if (truncated) { truncatedMaterials++; item.scopes.forEach(scope => limited.add(scope)); }
    }
    return { materials, omittedMaterials, truncatedMaterials, limitedScopes: AI_REVIEW_SCOPES.filter(scope => limited.has(scope)) };
}
