import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { readerToolbarHarness } from './reader-toolbar-menu.test.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const objectId = 'h-2222222222222222';
const downstreamId = 'h-3333333333333333';
const chapter = 'book/01-main.md';
const baselineText = [
    '# #h-1111111111111111 第一章',
    '',
    `**命题 #${objectId}（零元）**：原陈述。`,
    '',
    '**证明**：原证明。$\\square$',
    '',
    `**推论 #${downstreamId}（应用）**：直接使用 @${objectId}。`,
    '',
    '**证明**：应用的原证明。$\\square$',
    ''
].join('\n');
const revisedText = baselineText.replace('原陈述。', '新增假设后的陈述。').replace('应用的原证明。', '应用的新证明。');

function git(root, args, date) {
    const env = { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) };
    return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
        cwd: root, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
}

async function backendContract() {
    const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-revision-review-'));
    let server;
    try {
        const bundle = path.join(fixture, 'server.cjs');
        await build({
            entryPoints: [path.join(repo, 'src/reader/server.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'cjs',
            alias: { '@math-workspace/core': path.join(repo, 'packages/core/src/formal-core.ts') }, logLevel: 'silent'
        });
        const root = path.join(fixture, 'writing'), staticRoot = path.join(fixture, 'static');
        await Promise.all(['.math-workspace', 'book'].map(folder => fs.mkdir(path.join(root, folder), { recursive: true })));
        await fs.mkdir(staticRoot);
        const writing = path.join(root, chapter);
        await fs.writeFile(path.join(root, '.math-workspace/config.json'), JSON.stringify({ language: 'zh', scan: { exclude: ['.math-workspace/**'] } }));
        await fs.writeFile(writing, baselineText);
        git(root, ['init', '-q']);
        git(root, ['config', 'user.name', 'Reader fixture']);
        git(root, ['config', 'user.email', 'reader@example.invalid']);
        git(root, ['add', '.']);
        git(root, ['commit', '-qm', 'Original manuscript'], '2020-02-01T10:00:00+00:00');
        const base = git(root, ['rev-parse', 'HEAD']);

        const { startReaderServer } = require(bundle);
        const start = () => startReaderServer({ rootPath: root, staticRoot, port: 0,
            recentProjectsPath: path.join(fixture, 'projects.json'), locationRegistryPath: path.join(fixture, 'locations.json') });
        let state;
        const api = (route, body) => fetch(server.url + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { 'content-type': 'application/json', 'x-math-workspace-token': state.requestToken, 'x-math-workspace-project': state.projectId },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const read = async (route, body) => {
            const response = await api(route, body);
            assert.equal(response.status, 200);
            return response.json();
        };
        const open = async () => {
            server = await start();
            state = await (await fetch(server.url + '/api/state')).json();
        };

        // A new Reader first opened after the commit still starts on the other side of it.
        await fs.writeFile(writing, revisedText);
        git(root, ['add', chapter]); git(root, ['commit', '-qm', 'Revise hypotheses and proof']);
        const head = git(root, ['rev-parse', 'HEAD']);
        await open();
        const review = await read('/api/revision-review', {});
        assert.equal(review.head, head);
        assert.equal(review.base.id, base);
        assert.deepEqual(review.revisions.map(revision => revision.id), [head, base]);
        const pageQuery = '?path=' + encodeURIComponent(chapter);
        assert.deepEqual((await read('/api/file-changes')).files, {});
        assert.deepEqual((await read('/api/page-changes' + pageQuery)).ranges, []);
        const pinned = '&base=' + base;
        assert.deepEqual((await read('/api/file-changes?base=' + base)).files, { [chapter]: 'modified' });
        const page = await read('/api/page-changes' + pageQuery + pinned);
        assert.equal(page.commit, base);
        assert.ok(page.ranges.length > 0);
        assert.deepEqual(page.reviewObjects.map(item => [item.id, item.changes]), [[objectId, ['statement']], [downstreamId, ['proof']]]);
        assert.deepEqual(page.reviewObjects[0].downstream, [{ filePath: chapter, line: 7, title: '应用', where: 'statement' }]);
        assert.equal((await read('/api/page-before' + pageQuery + pinned)).content, baselineText);

        await server.close(); server = undefined;
        await open();
        assert.equal((await read('/api/revision-review', {})).base.id, base, 'The baseline survives reopening the Reader.');
        const workingText = revisedText + '\n仍待复核的未提交段落。\n';
        await fs.writeFile(writing, workingText);
        await server.close(); server = undefined;
        await open();
        assert.equal((await read('/api/revision-review', { base: head })).base.id, head);
        assert.equal((await api('/api/revision-review', { base: 'HEAD~1' })).status, 400);
        assert.equal((await api('/api/revision-review', { base: 'f'.repeat(40) })).status, 409);
        assert.deepEqual((await read('/api/file-changes?base=' + head)).files, { [chapter]: 'modified' },
            'Advancing to a committed baseline leaves working-tree edits visible.');
        assert.deepEqual((await read('/api/page-changes' + pageQuery + '&base=' + head)).reviewObjects, []);
        assert.equal((await read('/api/page-before' + pageQuery + '&base=' + head)).content, revisedText);
        assert.equal(git(root, ['status', '--porcelain']), 'M ' + chapter);
        git(root, ['add', chapter]); git(root, ['commit', '-qm', 'Commit while reviewing']);
        const stillReviewing = await read('/api/revision-review', {});
        assert.equal(stillReviewing.base.id, head);
        assert.equal(stillReviewing.head, git(root, ['rev-parse', 'HEAD']));
        assert.deepEqual((await read('/api/file-changes')).files, {});
        assert.deepEqual((await read('/api/file-changes?base=' + head)).files, { [chapter]: 'modified' },
            'An active review keeps the same changes after a subsequent commit.');
    } finally {
        await server?.close();
        await fs.rm(fixture, { recursive: true, force: true });
    }
}

async function uiContract() {
    const h = await readerToolbarHarness(), { app, document, find, click } = h;
    const base = 'a'.repeat(40), head = 'b'.repeat(40);
    const file = { filePath: chapter, title: '第一章', documentMode: 'formal' };
    const paragraph = document.createElement('p');
    paragraph.dataset.sourceStartLine = paragraph.dataset.sourceEndLine = '3';
    app.article.append(paragraph);
    app.page = { filePath: chapter, page: file, sourceHash: 'rendered', dependencyMarkers: {} };
    const locations = [];
    app.scrollToSourceLocation = location => locations.push(location.line);
    h.setRequestHandler(async (route, options) => {
        const selected = JSON.parse(options.body || '{}').base || base;
        let data;
        if (route === '/api/revision-review') data = { status: 'ready', base: { id: selected }, head, revisions: [{ id: head }, { id: base }] };
        if (route === '/api/file-changes?base=' + base) data = { status: 'ready', revision: 1, commit: base, head, files: { [chapter]: 'modified' } };
        if (route === '/api/file-changes?base=' + head) data = { status: 'ready', revision: 1, commit: head, head, files: {} };
        if (route.startsWith('/api/page-changes?path=')) {
            const commit = new URL(route, 'http://localhost').searchParams.get('base');
            data = { status: 'ready', filePath: chapter, sourceHash: 'rendered', commit, deletions: [],
                ranges: commit === base ? [{ startLine: 3, endLine: 3 }] : [],
                reviewObjects: commit === base ? [{ id: objectId, title: '零元', display: '命题 1.1', line: 3,
                    changes: ['statement'], downstream: [{ filePath: chapter, line: 7, title: '应用', where: 'statement' }] }] : [] };
        }
        if (route.startsWith('/api/page-before?path=')) data = { status: 'ready', filePath: chapter,
            sourceHash: 'rendered', commit: base, baseline: 'revision', content: baselineText, hunks: [] };
        assert.ok(data, route);
        return { ok: true, json: async () => data };
    });
    try {
        app.applyState({ ...app.state, requestToken: 'token', pages: [file] });
        app.uncommitted.bind({ filePath: chapter, sourceHash: 'rendered', project: 'project-a', token: 'token' });
        assert.equal(h.createRequests.length, 0, 'Git review is opt-in.');
        const open = async () => {
            click(find('[data-tool-menu="review"]'));
            click(find('[data-panel="revision-review"]'));
            await new Promise(resolve => setImmediate(resolve));
        };
        await open();
        assert.equal(find('#reader-revision-baseline').value, base);
        assert.equal(find('#reader-revision-manuscript').value, chapter);
        assert.match(find('.is-revision-review').textContent, /陈述改动/);
        assert.ok(paragraph.classList.contains('has-uncommitted-change'));
        click(find('.reader-revision-link'));
        assert.deepEqual(locations, [3]);
        assert.ok(paragraph.classList.contains('has-uncommitted-change'), 'Jumping back to the text keeps the highlights.');
        await open();
        const comparison = find('.reader-revision-actions').querySelectorAll('button').find(node => node.textContent === '对照旧稿');
        click(comparison);
        await new Promise(resolve => setImmediate(resolve));
        assert.match(find('#reader-change-preview').textContent, /审阅基准/);
        assert.ok(h.createRequests.some(request => request.route === '/api/page-before?path=' + encodeURIComponent(chapter) + '&base=' + base));
        app.changeNavigation.closePreview(false);
        await open();
        const selector = find('#reader-revision-baseline');
        selector.value = head; selector.emit('change');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(find('#reader-revision-baseline').value, head);
        assert.match(find('.is-revision-review').textContent, /没有稿件改动/);
        assert.ok(!paragraph.classList.contains('has-uncommitted-change'));
    } finally {
        app.uncommitted.dispose();
        h.restore();
    }
}

export async function testReaderRevisionReview() {
    await backendContract();
    await uiContract();
    console.log('Reader revision review: committed and working changes, persistent baseline, precise claim differences, downstream links, and the review menu passed.');
}
