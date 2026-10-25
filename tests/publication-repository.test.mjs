import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'esbuild';
import { publicationFixture, buildPublicationFixture } from './publications.test.mjs';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (root, ...args) => { const value = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' }); assert.equal(value.status, 0, value.stderr); return value.stdout.trim(); };

async function hostedContracts(temporary) {
    const output = path.join(temporary, 'host.cjs');
    await bundle({ entryPoints: [path.join(repo, 'src/publication/repository-host.ts')], outfile: output, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
    const { publishHostedRelease, verifyHostedRelease } = createRequire(import.meta.url)(output);
    for (const provider of ['github', 'gitlab']) {
        const state = { schema: 'math-workspace.publication-repository/v1', profileId: 'book', buildId: 'b'.repeat(32), manifestSha256: 'a'.repeat(64), commit: 'c'.repeat(40), status: 'unknown', pending: 'release', updatedAt: new Date().toISOString(),
            target: { provider, url: `https://${provider}.com/example/book.git`, branch: 'main', tag: 'v1', directory: 'editions/v1', tokenEnv: 'RELEASE_TEST_TOKEN' } };
        const files = ['publication.pdf', 'source.zip', 'release.json'].map(artifact => { const bytes = Buffer.from('Test artifact: ' + artifact); return { artifact, bytes, sha256: hash(bytes) }; });
        let release, created = 0, lost = true, corrupt = false, anonymous = false;
        const bytes = new Map(), assets = [];
        const fetch = async (input, options = {}) => {
            const url = new URL(input), method = options.method || 'GET', auth = options.headers?.Authorization || options.headers?.['PRIVATE-TOKEN'];
            if (anonymous) assert.equal(auth, undefined, 'Public verification must not forward credentials');
            const isApi = provider === 'github' ? ['api.github.com', 'uploads.github.com'].includes(url.hostname) : url.pathname.startsWith('/api/v4/');
            if (!isApi) { const name = decodeURIComponent(url.pathname.split('/').pop()); return new Response(corrupt && name === 'source.zip' ? Buffer.from('changed') : bytes.get(name)); }
            if (provider === 'gitlab' && url.pathname.endsWith('/projects/example%2Fbook')) return Response.json({ id: 1234, path_with_namespace: 'example/book', visibility: 'public' });
            if (provider === 'github' && url.pathname === '/repos/example/book') return Response.json({ private: false, full_name: 'example/book' });
            if (/\/releases\/tags\/v1$/.test(url.pathname) || provider === 'gitlab' && url.pathname.endsWith('/releases/v1')) return release ? Response.json(release) : new Response('', { status: 404 });
            if (provider === 'github' && method === 'GET' && url.pathname.endsWith('/releases')) return Response.json(release ? [release] : []);
            if (provider === 'github' && method === 'GET' && url.pathname.endsWith('/assets')) return Response.json(assets);
            if (provider === 'github' && method === 'POST' && url.hostname === 'uploads.github.com') {
                const name = url.searchParams.get('name'), value = Buffer.from(options.body); bytes.set(name, value);
                const asset = { id: assets.length + 1, name, size: value.length, digest: 'sha256:' + hash(value), browser_download_url: `https://github.com/example/book/releases/download/v1/${name}` }; assets.push(asset); return Response.json(asset);
            }
            if (provider === 'gitlab' && method === 'POST' && url.pathname.endsWith('/uploads')) {
                const file = options.body.get('file'), value = Buffer.from(await file.arrayBuffer()); bytes.set(file.name, value);
                return Response.json({ full_path: `/-/project/1234/uploads/hash/${file.name}` });
            }
            if (method === 'POST' && url.pathname.endsWith('/releases')) {
                created++; const data = JSON.parse(options.body); release = { id: 44, ...data };
                if (provider === 'gitlab') { release.assets = { links: data.assets.links }; if (lost) { lost = false; throw new Error('Lost publication acknowledgement'); } }
                return Response.json(release);
            }
            if (provider === 'github' && method === 'PATCH') { release.draft = false; if (lost) { lost = false; throw new Error('Lost publication acknowledgement'); } return Response.json(release); }
            throw new Error('Unexpected hosted release request: ' + method + ' ' + url);
        };
        const options = { fetch, environment: { RELEASE_TEST_TOKEN: 'TEST_ONLY' } }; let saved = state;
        await assert.rejects(publishHostedRelease(state, files, { title: 'Book', version: '1' }, options, async value => { saved = structuredClone(value); }), /unknown/);
        const resumed = await publishHostedRelease(saved, files, { title: 'Book', version: '1' }, options, async value => { saved = structuredClone(value); });
        assert.equal(created, 1, 'Lost acknowledgements must reuse the same release'); assert.equal(resumed.assets.length, files.length);
        anonymous = true; await verifyHostedRelease(resumed, files, options);
        corrupt = true; await assert.rejects(verifyHostedRelease(resumed, files, options), /differs/);
    }
}

export async function testPublicationRepository() {
    const f = await publicationFixture(), target = await fs.mkdtemp(path.join(os.tmpdir(), 'math-publication-target-'));
    try {
        git(target, 'init', '--bare', '--quiet'); git(f.root, 'init', '--quiet'); git(f.root, 'config', 'user.name', 'Fixture'); git(f.root, 'config', 'user.email', 'fixture@localhost'); git(f.root, 'add', '.'); git(f.root, 'commit', '--quiet', '-m', 'Initial manuscript');
        const sourceHead = git(f.root, 'rev-parse', 'HEAD'), indexBefore = await fs.readFile(path.join(f.root, '.git/index'));
        f.profile.delivery = { repository: { provider: 'git', url: new URL('file://' + target).toString(), branch: 'main', tag: 'v0.1.0', directory: 'editions/v0.1.0' } };
        await f.service.save(f.profile, null); const build = await buildPublicationFixture(f);
        const stale = await f.service.reviewRepository('book', build.id, build.manifestSha256);
        assert.equal(stale.baseCommit, null); assert(stale.files.some(file => file.path.endsWith('/artifacts/source.zip')));
        // An independent source push invalidates the reviewed repository state.
        git(f.root, 'push', '--quiet', target, 'HEAD:refs/heads/main');
        await assert.rejects(f.service.publishRepository('book', build.id, { manifestSha256: build.manifestSha256, fingerprint: stale.fingerprint }), /changed after review/);
        const plan = await f.service.reviewRepository('book', build.id, build.manifestSha256);
        const published = await f.service.publishRepository('book', build.id, { manifestSha256: build.manifestSha256, fingerprint: plan.fingerprint });
        assert.equal(published.status, 'published'); assert.equal(git(target, 'rev-parse', 'refs/heads/main'), published.commit); assert.equal(git(target, 'rev-parse', 'refs/tags/v0.1.0'), published.commit);
        assert.equal(git(f.root, 'rev-parse', 'HEAD'), sourceHead); assert.deepEqual(await fs.readFile(path.join(f.root, '.git/index')), indexBefore);
        assert.equal(git(target, 'show', `${published.commit}:book1/01-one.md`), (await fs.readFile(path.join(f.root, 'book1/01-one.md'), 'utf8')).trim(), 'Unrelated remote files are retained');
        assert(!git(target, 'ls-tree', '-r', '--name-only', published.commit, '--', 'editions/v0.1.0').includes('02-two.md'));
        const verified = await f.service.verifyRepository('book', build.id, build.manifestSha256); assert.equal(verified.verification.status, 'verified', JSON.stringify(verified));
        const receiptPath = path.join(f.store, `repositories/book/${build.id}.json`);
        await fs.writeFile(receiptPath, JSON.stringify({ ...published, status: 'unknown', pending: 'push' }));
        const resumedPlan = await f.service.reviewRepository('book', build.id, build.manifestSha256); assert.equal(resumedPlan.alreadyPublished, true);
        const resumed = await f.service.publishRepository('book', build.id, { manifestSha256: build.manifestSha256, fingerprint: resumedPlan.fingerprint }); assert.equal(resumed.commit, published.commit);
        f.profile.version = '0.2.0'; f.profile.delivery.repository.directory = 'editions/v0.2.0'; await f.service.save(f.profile, 1);
        const next = await buildPublicationFixture(f); await assert.rejects(f.service.reviewRepository('book', next.id, next.manifestSha256), /tag already exists/);
        f.profile.delivery.repository.tag = 'v0.2.0'; await f.service.save(f.profile, 2);
        const nextBuild = await buildPublicationFixture(f), nextPlan = await f.service.reviewRepository('book', nextBuild.id, nextBuild.manifestSha256);
        await f.service.publishRepository('book', nextBuild.id, { manifestSha256: nextBuild.manifestSha256, fingerprint: nextPlan.fingerprint });
        assert.equal((await f.service.verifyRepository('book', build.id, build.manifestSha256)).verification.status, 'verified', 'Historical editions retain their original tag and files');
        await hostedContracts(target);
        console.log('Publication repository: isolated real Git, stale refs, source/index preservation, exact tags, recovery, historical verification and hosted multi-file release contracts passed.');
    } finally { await fs.rm(f.root, { recursive: true, force: true }); await fs.rm(target, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await testPublicationRepository();
