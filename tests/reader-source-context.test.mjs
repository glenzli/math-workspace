import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { build } from 'esbuild';
import { readerToolbarHarness } from './reader-toolbar-menu.test.mjs';
import { readerUiLabels } from './reader-ui-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), require = createRequire(import.meta.url);
const digest = value => createHash('sha256').update(value).digest('hex');
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
export function fixtureGit(cwd, ...args) {
    const result = spawnSync('git', ['-c', 'user.name=Reader fixture', '-c', 'user.email=reader@example.invalid', ...args], { cwd, encoding: 'utf8', env: gitEnv() });
    assert.equal(result.status, 0, result.stdout + result.stderr); return result.stdout.trim();
}

export async function sourceFixture(prefix = 'source') {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `math-reader-${prefix}-`)));
    const main = path.join(root, 'project'), linked = path.join(root, 'linked');
    await fs.mkdir(main); fixtureGit(main, 'init', '-b', 'main');
    await fs.mkdir(path.join(main, '.math-workspace'));
    await fs.writeFile(path.join(main, '.math-workspace/config.json'), JSON.stringify({ language: 'en' }));
    await fs.mkdir(path.join(main, 'book'));
    await fs.writeFile(path.join(main, 'book/01-first.md'), '# First\n\nFirst page.\n');
    await fs.writeFile(path.join(main, 'book/02-second.md'), '# Second\n\nSecond page.\n');
    fixtureGit(main, 'add', '.'); fixtureGit(main, 'commit', '-m', 'Reader fixture');
    fixtureGit(main, 'worktree', 'add', '--detach', linked, 'HEAD');
    return { root, main, linked, async close() { await fs.rm(root, { recursive: true, force: true }); } };
}

export async function testReaderSourceContext() {
    const fixture = await sourceFixture();
    try {
        const bundled = path.join(fixture.root, 'source.cjs');
        await build({ entryPoints: [path.join(repo, 'src/reader/source-context.ts')], outfile: bundled, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
        const { readReaderSourceContext: read } = require(bundled);
        const indexBefore = digest(await fs.readFile(path.join(fixture.main, '.git/index')));
        const head = fixtureGit(fixture.main, 'rev-parse', 'HEAD');
        const primary = await read(fixture.main), detached = await read(fixture.linked);
        assert.deepEqual({ status: primary.status, root: primary.repositoryRoot, tree: primary.worktree, branch: primary.branch },
            { status: 'ready', root: fixture.main, tree: 'main', branch: 'main' });
        assert.equal(detached.worktree, 'linked'); assert.equal(detached.repositoryRoot, fixture.linked);
        assert.equal(detached.worktreeRoot, fixture.linked); assert.equal(detached.branch, undefined); assert.equal(detached.commit, head);
        const subtree = await read(path.join(fixture.main, 'book'));
        assert.equal(subtree.projectRoot, path.join(fixture.main, 'book')); assert.equal(subtree.worktreeRoot, fixture.main);
        assert.equal(digest(await fs.readFile(path.join(fixture.main, '.git/index'))), indexBefore);
        assert.equal(fixtureGit(fixture.main, 'rev-parse', 'HEAD'), head);
        assert.equal(fixtureGit(fixture.main, 'status', '--porcelain'), '');
        fixtureGit(fixture.main, 'checkout', '-b', 'chapter-review');
        assert.equal((await read(fixture.main)).branch, 'chapter-review', 'Source metadata follows the current checkout on refresh.');

        // A .git file is also used by separate Git directories; it does not imply a linked worktree.
        const separate = path.join(fixture.root, 'separate-project'), storage = path.join(fixture.root, 'storage');
        await fs.mkdir(separate); await fs.mkdir(storage);
        fixtureGit(separate, 'init', '-b', 'main', '--separate-git-dir', path.join(storage, '.git'));
        await fs.writeFile(path.join(separate, 'README.md'), '# Separate directory\n');
        fixtureGit(separate, 'add', '.'); fixtureGit(separate, 'commit', '-m', 'Separate fixture');
        const separateContext = await read(separate);
        assert.equal(separateContext.worktree, 'main'); assert.equal(separateContext.repositoryRoot, separate);
        assert.equal(separateContext.repositoryName, 'separate-project', 'Never guess repository identity from the parent of a directory called .git.');
        const separateLinked = path.join(fixture.root, 'separate-linked');
        fixtureGit(separate, 'worktree', 'add', '--detach', separateLinked, 'HEAD');
        assert.equal((await read(separateLinked)).repositoryRoot, separateLinked, 'The displayed root is always the selected checkout, including separate Git directories.');

        const ordinary = path.join(fixture.root, 'ordinary'); await fs.mkdir(ordinary);
        const previousGitDir = process.env.GIT_DIR;
        try { process.env.GIT_DIR = path.join(fixture.main, '.git'); assert.equal((await read(ordinary)).status, 'not-git', 'Inherited Git overrides cannot redirect source discovery to an unrelated repository.'); }
        finally { if (previousGitDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = previousGitDir; }
        const bin = path.join(fixture.root, 'bin'); await fs.mkdir(bin);
        await fs.writeFile(path.join(bin, 'git'), '#!/bin/sh\necho "fatal: repository metadata is unavailable" >&2\nexit 128\n', { mode: 0o755 });
        const previousPath = process.env.PATH;
        try { process.env.PATH = bin; assert.equal((await read(fixture.main)).status, 'unavailable', 'Git query failures are distinct from non-Git folders.'); }
        finally { process.env.PATH = previousPath; }
        await testSourceBadge(primary, detached);
    } finally { await fixture.close(); }
}

async function testSourceBadge(primary, detached) {
    const h = await readerToolbarHarness({ language: 'zh' });
    try {
        const source = await fs.readFile(path.join(repo, 'src/reader/web/reader-source-context.ts'), 'utf8'), exports = {};
        vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
            { exports, require: name => name === './reader-ui-labels' ? readerUiLabels : {}, document: h.document });
        const region = h.document.createElement('section'); h.document.body.append(region);
        let language = 'zh'; const waiting = [];
        const badge = new exports.ReaderSourceBadge(region, () => language, () => new Promise(resolve => waiting.push(resolve)));
        const flush = () => new Promise(resolve => setImmediate(resolve));
        badge.bind(primary.projectRoot); badge.bind(detached.projectRoot);
        waiting[1]({ ok: true, json: async () => detached }); await flush();
        assert.match(region.textContent, /关联工作树/); assert.match(region.textContent, /分离提交/);
        assert(region.textContent.includes(detached.projectRoot));
        waiting[0]({ ok: true, json: async () => primary }); await flush();
        assert.match(region.textContent, /关联工作树/, 'A late result for another root cannot change the displayed source.');
        const details = region.querySelector('details'), summary = region.querySelector('summary');
        assert(details && summary, 'The source disclosure uses native keyboard-operable details/summary.');
        details.open = true; summary.focus();
        language = 'en'; readerUiLabels.refreshReaderLabels(region);
        assert.match(region.textContent, /Source:.*Linked worktree.*Detached/);
        assert.equal(region.querySelector('details'), details); assert.equal(h.document.activeElement, summary);
        badge.bind('/plain/folder'); waiting[2]({ ok: true, json: async () => ({ projectRoot: '/plain/folder', status: 'not-git' }) }); await flush();
        assert.match(region.textContent, /Non-Git folder/); assert(!region.textContent.includes(detached.commit));
        badge.bind('/failed/folder'); waiting[3]({ ok: false }); await flush();
        assert.match(region.textContent, /Git info unavailable/); assert.match(region.textContent, /\/failed\/folder/);
        badge.bind(); assert.equal(region.hidden, true);
    } finally { h.restore(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await testReaderSourceContext();
