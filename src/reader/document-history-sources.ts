import * as fs from 'node:fs/promises';
import * as path from 'node:path';
const os = require('node:os');
import { PublicationStore } from '../publication/store';
import type { PublicationBuild } from '../publication/types';
import { documentHash, documentSafePath, historyId, MAX_SNAPSHOT_BYTES, saveDocumentSnapshot, type DocumentMilestone } from './document-history';
import type { ReaderGitHunk } from './git-change-types';
const { execFile } = require('node:child_process');

export interface DocumentHistorySource {
    id: string; label: string; recordedAt: string;
    kind: 'publication' | 'git-tag'; contentHash?: string;
    source: NonNullable<DocumentMilestone['source']>;
    available: boolean; artifacts?: string[];
}
function git(root: string, args: string[]): Promise<{ code: number; stdout: string }> {
    return new Promise(resolve => execFile('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
        cwd: root, env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
        encoding: 'utf8', timeout: 5000, maxBuffer: MAX_SNAPSHOT_BYTES + 1024 * 1024, windowsHide: true
    }, (error: any, stdout: string) => resolve({ code: error ? -1 : 0, stdout: stdout || '' })));
}

function publishedSource(profileId: string, buildId: string, receipt: DocumentMilestone['source'], manifest: any): DocumentMilestone['source'] {
    const profile = manifest.plan?.profile;
    return { profileId, buildId, ...receipt,
        ...(typeof profile?.releaseTag === 'string' ? { sourceTag: profile.releaseTag.slice(0, 256) } : {}),
        ...(typeof profile?.releaseCommit === 'string' ? { sourceCommit: profile.releaseCommit.slice(0, 256) } : {}) };
}

async function publicationReceipt(store: PublicationStore, build: PublicationBuild): Promise<DocumentMilestone['source'] | undefined> {
    const remote = await store.remote(build.profileId);
    const receipt = remote?.history?.find(item => item.buildId === build.id && item.pdfSha256 === build.pdfSha256)
        || (remote?.status === 'published' && remote.upload?.buildId === build.id && remote.upload.pdfSha256 === build.pdfSha256
            ? { recordId: remote.recordId || remote.draftId, versionDoi: remote.versionDoi } : undefined);
    if (receipt) return { recordId: receipt.recordId, doi: receipt.versionDoi };
    const verification = (await store.verifications(build.profileId)).find(item => item.buildId === build.id && item.pdfSha256 === build.pdfSha256 && item.status === 'verified');
    if (verification) return { recordId: verification.recordId, doi: verification.versionDoi };
    const repository = await store.repository(build.profileId, build.id);
    if (repository?.status === 'published' && !repository.pending && repository.manifestSha256 === build.manifestSha256 && /^[a-f0-9]{40,64}$/.test(repository.commit || '')) return { tag: repository.target.tag, commit: repository.commit };
}

async function gitFile(root: string, filePath: string, commit: string): Promise<{ blob: string; mode: string } | undefined> {
    const real = await fs.realpath(root), top = await git(real, ['rev-parse', '--show-toplevel']); if (top.code) return;
    const repository = top.stdout.trim(), relative = path.relative(repository, path.join(real, filePath)).split(path.sep).join('/');
    if (relative.startsWith('../')) return;
    const tree = await git(real, ['ls-tree', '-z', '--full-tree', commit, '--', relative]);
    const match = /^(100644|100755) blob ([a-f0-9]{40,64})\t([^\0]+)\0$/.exec(tree.stdout);
    if (tree.code || !match || match[3] !== relative) return;
    return { blob: match[2], mode: match[1] };
}

/** Local sources are discovered on request; tags alone never certify publication. */
export async function documentHistorySources(root: string, filePath: string): Promise<{ sources: DocumentHistorySource[]; warnings: string[] }> {
    const sources: DocumentHistorySource[] = [], warnings: string[] = [];
    const store = new PublicationStore(root);
    try {
        for (const profile of await store.profiles()) {
            const id = profile.profile.id;
            for (const build of await store.builds(id)) {
                const receipt = await publicationReceipt(store, build);
                if (!receipt) continue;
                try {
                    const manifest = JSON.parse((await store.artifact(id, build.id, 'manifest.json')).toString('utf8'));
                    const selected = [...manifest.plan.selected.map((page: any) => page.path), ...manifest.plan.frontMatter.map((item: any) => item.file), ...manifest.plan.backMatter.map((item: any) => item.file)];
                    if (!selected.includes(filePath)) continue;
                    const input = manifest.plan.inputs.find((item: any) => item.path === filePath); if (!input || !/^[a-f0-9]{64}$/.test(input.sha256)) continue;
                    const file = await store.directory(`builds/${id}/${build.id}/inputs/${filePath}`), available = await fs.stat(file).then(stat => stat.isFile() && stat.size <= MAX_SNAPSHOT_BYTES, () => false);
                    const source = publishedSource(id, build.id, receipt, manifest);
                    sources.push({ id: historyId(['publication', id, build.id, filePath]), label: build.version, kind: 'publication', contentHash: input.sha256,
                        recordedAt: build.createdAt, source, available, artifacts: ['publication.pdf', 'lean.zip', 'source.zip'].filter(name => manifest.artifacts[name]) });
                } catch { warnings.push(`Cannot read frozen publication ${id}/${build.id}.`); }
            }
        }
    } catch { warnings.push('Some local publication records are unavailable.'); }
    const tags = await git(root, ['for-each-ref', '--count=101', '--sort=-creatordate', '--format=%(refname:strip=2)%09%(creatordate:iso-strict)', 'refs/tags']);
    if (!tags.code) {
        const lines = tags.stdout.trim().split('\n').filter(Boolean);
        if (lines.length > 100) warnings.push('Showing the latest 100 local tags.');
        const deadline = Date.now() + 5000;
        for (const line of lines.slice(0, 100)) {
            if (Date.now() > deadline) { warnings.push('Tag discovery reached its time limit. Some older tags were not inspected.'); break; }
            const [tag, recordedAt] = line.split('\t'); if (!tag || tag.length > 256 || !recordedAt) continue;
            const result = await git(root, ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`]), commit = result.stdout.trim();
            if (result.code || !/^[a-f0-9]{40,64}$/.test(commit)) continue;
            const file = await gitFile(root, filePath, commit); if (!file) continue;
            sources.push({ id: historyId(['git-tag', tag, commit, filePath, file.blob]), label: tag, recordedAt, kind: 'git-tag', source: { tag, commit }, available: true });
        }
    }
    return { sources, warnings };
}

export async function readDocumentHistorySource(root: string, filePath: string, id: string): Promise<{ entry: DocumentMilestone; content: string }> {
    const candidate = (await documentHistorySources(root, filePath)).sources.find(item => item.id === id);
    if (!candidate?.available) throw new Error('The historical source is unavailable or changed. Reload its history.');
    let content: string;
    if (candidate.kind === 'publication') {
        const file = await new PublicationStore(root).directory(`builds/${candidate.source.profileId}/${candidate.source.buildId}/inputs/${filePath}`);
        content = await fs.readFile(file, 'utf8');
        if (documentHash(content) !== candidate.contentHash) throw new Error('The frozen publication source changed.');
    } else {
        const file = await gitFile(root, filePath, candidate.source.commit!); if (!file) throw new Error('The tag no longer contains this regular Markdown file.');
        const blob = await git(root, ['cat-file', 'blob', file.blob]); if (blob.code) throw new Error('The historical Git blob is unavailable.'); content = blob.stdout;
    }
    if (Buffer.byteLength(content) > MAX_SNAPSHOT_BYTES || content.includes('\0')) throw new Error('Invalid or oversized historical Markdown.');
    return { entry: { id: candidate.id, label: candidate.label.slice(0, 80), recordedAt: candidate.recordedAt, kind: candidate.kind,
        contentHash: documentHash(content), source: candidate.source }, content };
}

/** Git supplies exact change positions; neutral files exclude project filters and external diff. */
export async function documentHistoryHunks(previous: string, current: string): Promise<ReaderGitHunk[]> {
    if (previous === current) return [];
    if (Buffer.byteLength(previous) > MAX_SNAPSHOT_BYTES || Buffer.byteLength(current) > MAX_SNAPSHOT_BYTES) throw new Error('The comparison exceeds the snapshot limit.');
    const temporary = await require('node:fs/promises').mkdtemp(path.join(os.tmpdir(), 'math-document-compare-'));
    try {
        await fs.writeFile(path.join(temporary, 'before'), previous); await fs.writeFile(path.join(temporary, 'after'), current);
        const result = await new Promise<string>((resolve, reject) => execFile('git', ['--no-optional-locks', 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--text', '--unified=0', '--', 'before', 'after'],
            { cwd: temporary, env: { PATH: process.env.PATH, HOME: os.homedir(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull }, encoding: 'utf8', timeout: 5000, maxBuffer: MAX_SNAPSHOT_BYTES },
            (error: any, stdout: string) => error && error.code !== 1 ? reject(new Error('Cannot compare the historical manuscript.')) : resolve(stdout)));
        return [...result.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(match => ({ beforeStartLine: Number(match[1]), beforeCount: match[2] === undefined ? 1 : Number(match[2]), startLine: Number(match[3]), count: match[4] === undefined ? 1 : Number(match[4]) }));
    } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}

/** Publication already happened. Snapshot-registration failure must not erase that acknowledgement. */
export async function recordPublishedDocumentMilestones(root: string, profileId: string, buildId: string): Promise<number> {
    const store = new PublicationStore(root), build = await store.build(profileId, buildId), receipt = await publicationReceipt(store, build);
    if (!receipt) throw new Error('No publication acknowledgement binds this frozen build.');
    const manifest = JSON.parse((await store.artifact(profileId, buildId, 'manifest.json')).toString('utf8'));
    const config = JSON.parse(await fs.readFile(await documentSafePath(root, '.math-workspace/config.json'), 'utf8'));
    const { readDocumentState, updateDocumentState } = await import('./document-state');
    const selected: string[] = [...new Set<string>([...manifest.plan.selected.map((page: any) => page.path), ...manifest.plan.frontMatter.map((item: any) => item.file), ...manifest.plan.backMatter.map((item: any) => item.file)].filter(Boolean))];
    let count = 0;
    for (const filePath of selected) {
        const expected = manifest.plan.inputs.find((item: any) => item.path === filePath)?.sha256;
        const content = await fs.readFile(await store.directory(`builds/${profileId}/${buildId}/inputs/${filePath}`), 'utf8');
        if (documentHash(content) !== expected) throw new Error('The frozen publication source changed.');
        const current = await fs.readFile(await documentSafePath(root, filePath), 'utf8');
        const documents = new Map([[filePath, current]]), id = historyId(['publication', profileId, buildId, filePath]);
        const known = (await readDocumentState(root, config, documents)).records[filePath]?.history?.find(item => item.id === id);
        if (known && (known.kind !== 'publication' || known.contentHash !== expected || known.label !== build.version || known.recordedAt !== build.createdAt)) throw new Error('The immutable publication milestone changed.');
        if (known) await saveDocumentSnapshot(root, content);
        else await updateDocumentState(root, config, documents, { filePath, milestone: { content,
            entry: { id, label: build.version, kind: 'publication', contentHash: expected,
                recordedAt: build.createdAt, source: publishedSource(profileId, buildId, receipt, manifest) } } });
        count++;
    }
    return count;
}
