import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { publicationFixture, buildPublicationFixture, reservePublicationFixture } from './publications.test.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export async function testPublicationBundle() {
    let f, output, repository;
    const publicFetch = async (input, options = {}) => {
        if (options.headers?.Authorization) return f.remote.fetch(input, options);
        const url = new URL(input);
        const record = [...f.remote.records.values()].find(item => item.submitted);
        if (url.origin === 'https://handle.test.datacite.org') return new Response('', { status: 302, headers: { location: `https://sandbox.zenodo.org/records/${record.id}` } });
        if (url.pathname === `/records/${record?.id}`) return new Response('Published edition');
        if (url.pathname === `/api/records/${record?.id}`) return Response.json(record);
        const filename = decodeURIComponent(url.pathname.split('/').pop());
        const bytes = f.remote.fileBytes.get(filename);
        if (bytes) return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
        throw new Error('Unexpected public edition request: ' + url);
    };
    f = await publicationFixture({ serviceOptions: { fetch: publicFetch } });
    try {
        repository = await fs.mkdtemp(path.join(os.tmpdir(), 'math-publication-zenodo-first-'));
        assert.equal(spawnSync('git', ['init', '--bare', '--quiet', repository]).status, 0);
        f.profile.delivery = { extraFiles: ['LICENSE'], leanProjects: ['formal'], repository: { provider: 'git', url: new URL('file://' + repository).toString(), branch: 'main', tag: 'v0.1.0', directory: 'editions/v0.1.0' } };
        await f.put('LICENSE', 'TEST PUBLIC LICENSE\n');
        await f.put('book1/02-two.md', '# #h-2222222222222222 Second\n\nTheorem #h-bbbbbbbbbbbbbbbb (Two): NOT_FOR_PUBLIC_BODY_20261024.\n');
        await f.put('.math-workspace/config.json', JSON.stringify({ language: 'en', lean: { projects: [{ key: 'formal', root: 'formal/main', sourceRoots: ['.'], target: 'Formal' }] } }));
        await f.put('formal/main/lean-toolchain', 'leanprover/lean4:v4.24.0\n');
        await f.put('formal/main/lakefile.toml', 'name = "formal"\n[[lean_lib]]\nname = "Formal"\n');
        await f.put('formal/main/lake-manifest.json', JSON.stringify({ version: '1.1.0', packages: [{ type: 'path', name: 'shared', dir: '../shared' }] }));
        await f.put('formal/main/Formal.lean', '-- Math Workspace anchor: h-aaaaaaaaaaaaaaaa\ntheorem one : True := by trivial\n');
        await f.put('formal/shared/lean-toolchain', 'leanprover/lean4:v4.24.0\n');
        await f.put('formal/shared/lakefile.toml', 'name = "shared"\n');
        await f.put('formal/shared/lake-manifest.json', JSON.stringify({ version: '1.1.0', packages: [] }));
        await f.put('formal/shared/Shared.lean', 'def shared : Nat := 1\n');
        await f.put('formal/main/.lake/build/private.lean', 'PRIVATE_CACHE_NOT_FOR_PUBLIC\n');
        const remote = await reservePublicationFixture(f), plan = await f.service.plan(f.profile);
        assert(plan.delivery.files.some(file => file.path === 'formal/shared/Shared.lean'));
        assert(!plan.delivery.files.some(file => file.path.includes('.lake') || file.path === 'book1/02-two.md'));
        assert.equal(plan.delivery.report.mathematicalCorrectnessAssessed, false);
        const build = await f.service.build(f.profile, plan.fingerprint);
        assert(build.publicArtifacts.includes('lean.zip')); assert(!build.publicArtifacts.includes('manifest.json'));
        const source = await f.service.readArtifact('book', build.id, 'source.zip');
        assert(!source.bytes.includes(Buffer.from('NOT_FOR_PUBLIC_BODY'))); assert(!source.bytes.includes(Buffer.from('PRIVATE_CACHE')));
        output = await fs.mkdtemp(path.join(os.tmpdir(), 'math-publication-unpack-'));
        await fs.writeFile(path.join(output, 'source.zip'), source.bytes);
        const listed = spawnSync('unzip', ['-Z1', 'source.zip'], { cwd: output, encoding: 'utf8' }); assert.equal(listed.status, 0, listed.stderr);
        assert.match(listed.stdout, /formal\/shared\/Shared\.lean/); assert.match(listed.stdout, /build-pdf\.mjs/); assert.doesNotMatch(listed.stdout, /02-two|\.lake/);
        const extracted = spawnSync('unzip', ['-qq', 'source.zip', '-d', 'source'], { cwd: output, encoding: 'utf8' }); assert.equal(extracted.status, 0, extracted.stderr);
        assert.equal((await fs.readFile(path.join(output, 'source/formal/shared/Shared.lean'), 'utf8')).trim(), 'def shared : Nat := 1');
        assert.equal(spawnSync(process.execPath, ['--check', 'build-pdf.mjs'], { cwd: path.join(output, 'source') }).status, 0);
        assert.equal(spawnSync(process.execPath, ['--check', 'rebuild-lean.mjs'], { cwd: path.join(output, 'source') }).status, 0);
        const bin = path.join(output, 'bin'); await fs.mkdir(bin);
        await fs.writeFile(path.join(bin, 'elan'), '#!/bin/sh\nkill -TERM "$$"\n', { mode: 0o755 });
        const interrupted = spawnSync(process.execPath, ['rebuild-lean.mjs'], { cwd: path.join(output, 'source'), env: { ...process.env, PATH: bin }, encoding: 'utf8' });
        assert.equal(interrupted.status, 1, 'A terminated Lean build must not be reported as a successful rebuild.');
        // The public manifest includes only approved inputs; private plan/numbering inputs stay local.
        const release = JSON.parse((await f.service.readArtifact('book', build.id, 'release.json')).bytes);
        assert(!JSON.stringify(release).includes('02-two.md'));
        for (const line of (await f.service.readArtifact('book', build.id, 'checksums.sha256')).bytes.toString().trim().split('\n')) {
            const [digest, name] = line.split('  '); assert.equal(hash((await f.service.readArtifact('book', build.id, name)).bytes), digest);
        }
        const review = { pdfSha256: build.pdfSha256, manifestSha256: build.manifestSha256, remoteRevision: remote.revision };
        await assert.rejects(f.service.reviewUpload('book', build.id, { ...review, manifestSha256: undefined }), /complete edition manifest/);
        const uploadPlan = await f.service.reviewUpload('book', build.id, review); assert.equal(uploadPlan.add.length, build.publicArtifacts.length);
        const uploaded = await f.service.upload('book', build.id, { ...review, uploadFingerprint: uploadPlan.fingerprint });
        assert.equal(uploaded.upload.files.length, build.publicArtifacts.length);
        const published = await f.service.publish('book', build.id, { ...review, remoteRevision: uploaded.revision, recordId: uploaded.draftId });
        const repositoryPlan = await f.service.reviewRepository('book', build.id, build.manifestSha256);
        const repositoryReceipt = await f.service.publishRepository('book', build.id, { manifestSha256: build.manifestSha256, fingerprint: repositoryPlan.fingerprint });
        assert.equal(repositoryReceipt.status, 'published', 'A Zenodo acknowledgement must not invalidate the frozen bundle for repository delivery.');
        const verified = await f.service.verifyPublished('book', build.id, { pdfSha256: build.pdfSha256, recordId: published.recordId });
        assert.equal(verified.status, 'verified', JSON.stringify(verified)); assert.equal(verified.files.length, build.publicArtifacts.length);
        f.remote.fileBytes.set('lean.zip', Buffer.from('changed artifact'));
        const changed = await f.service.verifyPublished('book', build.id, { pdfSha256: build.pdfSha256, recordId: published.recordId });
        assert.equal(changed.status, 'failed'); assert.equal(changed.files.find(file => file.artifact === 'lean.zip').status, 'failed');
        // A local dependency outside the workspace cannot silently escape the public scope.
        await f.put('formal/main/lake-manifest.json', JSON.stringify({ version: '1.1.0', packages: [{ type: 'path', name: 'outside', dir: '../../../../outside' }] }));
        await assert.rejects(f.service.plan(f.profile), /normalized|eligible/);
        console.log('Publication bundle: scoped sources, Lean path closure, portable ZIP, manifest review, multi-file upload and anonymous verification passed.');
    } finally { await fs.rm(f.root, { recursive: true, force: true }); if (output) await fs.rm(output, { recursive: true, force: true }); if (repository) await fs.rm(repository, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await testPublicationBundle();
