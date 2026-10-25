import * as path from 'node:path';
import { PublicationStore, canonical, sha256 } from './store';
import { publicArtifactBytes } from './artifacts';
import { publicationZipFiles } from './zip';
import { repositoryTarget } from './delivery';
import { inspectHostedRepository, publishHostedRelease, verifyHostedRelease } from './repository-host';
import type { PublicationPlan, PublicationRepositoryPlan, PublicationRepositoryReview, PublicationRepositoryState, PublicationServiceOptions } from './types';
const fs = require('node:fs/promises');
const os = require('node:os');
const childProcess = require('node:child_process');

/** All Git writes are confined to a disposable bare repository. User checkouts and indexes stay untouched. */
function gitCredentials(target: PublicationRepositoryPlan['target'], options: PublicationServiceOptions): Record<string, string> {
    if (target.provider === 'git' || !target.url.startsWith('https://')) return {};
    const token = (options.environment || process.env)[target.tokenEnv!]; if (!token) return {};
    const host = target.provider === 'github' ? 'github.com' : 'gitlab.com';
    const authorization = Buffer.from(`${target.provider === 'github' ? 'x-access-token' : 'oauth2'}:${token}`).toString('base64');
    return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `http.https://${host}/.extraHeader`, GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${authorization}` };
}
async function git(cwd: string, args: string[], input?: any, identity = false, credential: Record<string, string> = {}): Promise<any> {
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') && !/(?:TOKEN|SECRET|PASSWORD)$/.test(key))),
        GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1',
        ...(identity ? { GIT_AUTHOR_NAME: 'Math Workspace', GIT_AUTHOR_EMAIL: 'publication@localhost', GIT_COMMITTER_NAME: 'Math Workspace', GIT_COMMITTER_EMAIL: 'publication@localhost' } : {}), ...credential };
    return new Promise((resolve, reject) => {
        const child = childProcess.execFile('git', ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false', '-c', 'protocol.ext.allow=never', ...args],
            { cwd, env, timeout: 60000, maxBuffer: 200 * 1024 * 1024, encoding: 'buffer' }, (error: any, stdout: any) => error ? reject(new Error('The Git publication operation did not complete. Read the target state before retrying.')) : resolve(stdout));
        child.stdin.on('error', () => undefined); child.stdin.end(input);
    });
}
async function heads(target: PublicationRepositoryPlan['target'], options: PublicationServiceOptions = {}): Promise<{ baseCommit: string | null; tagCommit: string | null }> {
    const output = (await git(os.tmpdir(), ['ls-remote', '--', target.url, `refs/heads/${target.branch}`, `refs/tags/${target.tag}`, `refs/tags/${target.tag}^{}`], undefined, false, gitCredentials(target, options))).toString('utf8');
    const refs = new Map<string, string>();
    for (const line of output.trim().split('\n').filter(Boolean)) {
        const [hash, ref] = line.split(/\s+/); if (!/^[a-f0-9]{40,64}$/.test(hash)) throw new Error('Invalid remote Git revision.'); refs.set(ref, hash);
    }
    return { baseCommit: refs.get(`refs/heads/${target.branch}`) || null, tagCommit: refs.get(`refs/tags/${target.tag}^{}`) || refs.get(`refs/tags/${target.tag}`) || null };
}
async function temporary<T>(action: (directory: string) => Promise<T>): Promise<T> {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'math-publication-git-'));
    try { await git(directory, ['init', '--bare', '--quiet']); return await action(directory); }
    finally { await fs.rm(directory, { recursive: true, force: true }); }
}

export class PublicationRepository {
    constructor(private readonly store: PublicationStore, private readonly options: PublicationServiceOptions, private readonly current: (profile: any) => Promise<PublicationPlan>) {}
    private async edition(profileId: string, buildId: string, manifestSha256: string, fresh = true) {
        const build = await this.store.build(profileId, buildId);
        if (!build.publicArtifacts || build.manifestSha256 !== manifestSha256) throw new Error('Review the exact complete publication manifest before repository delivery.');
        const manifest = JSON.parse((await this.store.artifact(profileId, buildId, 'manifest.json')).toString('utf8'));
        const target = repositoryTarget(manifest.plan.profile.delivery?.repository);
        if (fresh) {
            const saved = await this.store.profile(profileId);
            const current = saved && await this.current(saved.profile), frozenDoi = manifest.plan.doi;
            // Finishing Zenodo must not invalidate the same frozen bundle's other destinations.
            const sameDoiProgress = current?.doi.source === 'zenodo' && frozenDoi.source === 'zenodo'
                && current.doi.state === 'published' && frozenDoi.state === 'reserved'
                && current.doi.versionDoi === frozenDoi.versionDoi && current.doi.recordId === frozenDoi.recordId
                && (!current.doi.conceptDoi || !frozenDoi.conceptDoi || current.doi.conceptDoi === frozenDoi.conceptDoi);
            const fingerprint = sameDoiProgress ? sha256(canonical({ ...current, fingerprint: undefined, doi: frozenDoi })) : current?.fingerprint;
            if (!saved || fingerprint !== build.fingerprint) throw new Error('The publication sources or target changed. Build and review the current edition.');
        }
        const files = await publicArtifactBytes(this.store, build), sources = publicationZipFiles((await this.store.artifact(profileId, buildId, 'source.zip')));
        for (const file of files.filter(item => ['CITATION.cff', 'release.json'].includes(item.artifact))) sources.set(file.artifact, file.bytes);
        const checksums = [...sources].sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes]) => `${sha256(bytes)}  ${name}`).join('\n') + '\n';
        if (sources.has('SOURCE-CHECKSUMS.sha256')) throw new Error('A source file conflicts with the repository checksum manifest.');
        sources.set('SOURCE-CHECKSUMS.sha256', Buffer.from(checksums));
        const projected = new Map<string, any>();
        for (const [name, bytes] of sources) projected.set(`${target.directory}/${name}`, bytes);
        // Generic Git mirrors have no release-asset service; their artifact folder is explicit in review.
        if (target.provider === 'git') for (const file of files) projected.set(`${target.directory}/artifacts/${file.artifact}`, file.bytes);
        const modes = new Map<string, number>((manifest.plan.delivery.files || []).map(file => [`${target.directory}/${file.path}`, file.mode || 0o644]));
        return { build, manifest, target, projected, files, modes };
    }
    async review(profileId: string, buildId: string, manifestSha256: string): Promise<PublicationRepositoryPlan> {
        const edition = await this.edition(profileId, buildId, manifestSha256), state = await this.store.repository(profileId, buildId);
        await inspectHostedRepository(edition.target, this.options);
        const remote = await heads(edition.target, this.options);
        if (state && (state.manifestSha256 !== manifestSha256 || canonical(state.target) !== canonical(edition.target))) throw new Error('This edition is already bound to another repository target.');
        if (remote.tagCommit && state?.commit !== remote.tagCommit) throw new Error('This release tag already exists and is not bound to this reviewed edition. Choose a new version and tag.');
        const content = { profileId, buildId, manifestSha256, target: edition.target, ...remote,
            files: [...edition.projected].map(([name, bytes]) => ({ path: name, bytes: bytes.length, sha256: sha256(bytes), mode: edition.modes.get(name) || 0o644 })),
            alreadyPublished: !!state?.commit && remote.tagCommit === state.commit };
        return { ...content, fingerprint: sha256(canonical(content)) };
    }
    async publish(profileId: string, buildId: string, review: PublicationRepositoryReview): Promise<PublicationRepositoryState> {
        return this.store.locked(profileId, async () => {
            const plan = await this.review(profileId, buildId, review.manifestSha256);
            if (plan.fingerprint !== review.fingerprint) throw new Error('The public repository changed after review. Review its file and ref changes again.');
            const edition = await this.edition(profileId, buildId, review.manifestSha256);
            if (edition.target.provider !== 'git' && !(this.options.environment || process.env)[edition.target.tokenEnv!]) throw new Error(`Configure ${edition.target.tokenEnv} in the server process before publishing hosted release assets.`);
            let state = await this.store.repository(profileId, buildId) || { schema: 'math-workspace.publication-repository/v1' as const, profileId, buildId, manifestSha256: review.manifestSha256, target: edition.target, status: 'prepared' as const, updatedAt: new Date().toISOString() };
            if (!plan.alreadyPublished) {
                state = await temporary(async directory => {
                    if (plan.baseCommit) {
                        await git(directory, ['fetch', '--quiet', '--no-tags', '--', plan.target.url, `refs/heads/${plan.target.branch}`], undefined, false, gitCredentials(plan.target, this.options));
                        const fetched = (await git(directory, ['rev-parse', 'FETCH_HEAD'])).toString().trim();
                        if (fetched !== plan.baseCommit) throw new Error('The repository branch changed after review.');
                        await git(directory, ['read-tree', fetched]);
                        const prior = await git(directory, ['ls-tree', '-r', '-z', fetched, '--', plan.target.directory]);
                        if (prior.length) throw new Error('The edition directory already contains files. Existing repository files are never replaced; choose a new version directory.');
                    } else await git(directory, ['read-tree', '--empty']);
                    const index: any[] = [];
                    for (const [name, bytes] of edition.projected) {
                        const hash = (await git(directory, ['hash-object', '-w', '--stdin'], bytes)).toString().trim();
                        index.push(Buffer.from(`${edition.modes.get(name) === 0o755 ? '100755' : '100644'} ${hash}\t${name}\0`));
                    }
                    await git(directory, ['update-index', '-z', '--index-info'], Buffer.concat(index));
                    const tree = (await git(directory, ['write-tree'])).toString().trim();
                    const commit = (await git(directory, ['commit-tree', tree, ...(plan.baseCommit ? ['-p', plan.baseCommit] : [])], `Publish ${edition.manifest.plan.profile.title} ${edition.build.version}\n\nManifest-SHA256: ${review.manifestSha256}\n`, true)).toString().trim();
                    const pending: PublicationRepositoryState = { ...state, commit, baseCommit: plan.baseCommit, fingerprint: plan.fingerprint, status: 'unknown', pending: 'push', updatedAt: new Date().toISOString() };
                    await this.store.writeRepository(pending);
                    // Fast-forward only, with the branch and new lightweight tag committed together.
                    await git(directory, ['push', '--atomic', '--', plan.target.url, `${commit}:refs/heads/${plan.target.branch}`, `${commit}:refs/tags/${plan.target.tag}`], undefined, false, gitCredentials(plan.target, this.options));
                    const observed = await heads(plan.target, this.options);
                    if (observed.baseCommit !== commit || observed.tagCommit !== commit) throw new Error('Read back the repository refs before claiming a successful push.');
                    return pending;
                });
            }
            if (!state.commit) throw new Error('The repository publication has no acknowledged source commit.');
            state = { ...state, status: 'unknown', pending: 'release', updatedAt: new Date().toISOString() }; await this.store.writeRepository(state);
            if (state.target.provider !== 'git') state = await publishHostedRelease(state, edition.files, edition.manifest.plan.profile, this.options, async value => this.store.writeRepository(value));
            state = { ...state, status: 'published', pending: undefined, updatedAt: new Date().toISOString() }; await this.store.writeRepository(state); return state;
        });
    }
    async verify(profileId: string, buildId: string, manifestSha256: string): Promise<PublicationRepositoryState> {
        return this.store.locked(profileId, async () => {
            const edition = await this.edition(profileId, buildId, manifestSha256, false), state = await this.store.repository(profileId, buildId);
            if (!state?.commit || canonical(state.target) !== canonical(edition.target)) throw new Error('There is no repository receipt bound to this edition.');
            let status: 'verified' | 'pending' | 'failed' = 'pending', detail = 'Repository verification has not completed.';
            try {
                const remote = await heads(state.target);
                if (remote.tagCommit !== state.commit) { status = 'failed'; detail = 'The public release tag differs from this edition.'; }
                else {
                    await temporary(async directory => {
                        await git(directory, ['fetch', '--quiet', '--no-tags', '--', state.target.url, `refs/tags/${state.target.tag}`]);
                        const rows = (await git(directory, ['ls-tree', '-r', '-z', state.commit!, '--', state.target.directory])).toString().split('\0').filter(Boolean);
                        if (rows.length !== edition.projected.size) throw new Error('The public source file set differs from this edition.');
                        for (const row of rows) {
                            const match = /^(100644|100755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(row);
                            if (!match || !edition.projected.has(match[3])) throw new Error('The public source tree has an unexpected file or mode.');
                            if (match[1] !== (edition.modes.get(match[3]) === 0o755 ? '100755' : '100644')) throw new Error('A public source mode differs from this edition.');
                            const bytes = await git(directory, ['cat-file', 'blob', match[2]]);
                            if (!bytes.equals(edition.projected.get(match[3]))) throw new Error('A public source file differs from the frozen edition.');
                        }
                    });
                    if (state.target.provider !== 'git') await verifyHostedRelease(state, edition.files, this.options);
                    status = 'verified'; detail = 'The public tag, exact source file set and every release artifact match this edition.';
                }
            } catch (error) { detail = error instanceof Error ? error.message : 'The public verification could not finish.'; status = /differs|unexpected|missing|changed/.test(detail) ? 'failed' : 'pending'; }
            const result = { ...state, verification: { checkedAt: new Date().toISOString(), status, detail } }; await this.store.writeRepository(result); return result;
        });
    }
}
